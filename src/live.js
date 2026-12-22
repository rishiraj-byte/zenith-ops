// Live video: one player for every kind of live source the app meets — YouTube videos and channels, HLS (.m3u8),
// MP4/WebM, MJPEG, refreshing still images and any other web page (sandboxed). Also the safety check for links you add.
//
// Why 5.3 rewrote this (measured 22 Dec 2026 from the owner's PC):
//  · the camera card was re-rendered every second, which reloaded the player every second — no stream could start;
//  · 355 of the 659 YouTube webcams in the bundled list were no longer live (220 ended, 82 deleted, 34 private, 18 old
//    recordings, 1 offline) and 3 of the 12 news video IDs had ended;
//  · YouTube watch/youtu.be links were put straight into an iframe (YouTube refuses to be framed that way);
//  · 21 webcams were plain web pages and were shown as "No playable stream".
import { S, saveSettings } from './store.js';
import { esc } from './util.js';
import { getText, hasProxy } from './net.js';

// ── news channels ── checked 22 Dec 2026 from the owner's PC: every one played embedded (YouTube IFrame API "playing").
// vid = that day's live video; when it ends the player falls back to the channel's current live stream (on PC the launcher
// looks it up; elsewhere YouTube's embed/live_stream?channel=, which worked for 9 of these 18 channels that day).
// Sky News was dropped: its live video refused embedding (error 150).
export const NEWS_CHANNELS = [
  { id: 'dw', name: 'DW News', ch: 'UCknLrEdhRCp1aegoMqRaCZg', vid: 'LuKwFajn37U', groups: ['world', 'europe'], lang: 'EN' },
  { id: 'aje', name: 'Al Jazeera English', ch: 'UCNye-wNBqNL5ZzHSJj3l8Bg', vid: 'gCNeDWCI0vo', groups: ['world', 'mideast'], lang: 'EN' },
  { id: 'france24', name: 'France 24 English', ch: 'UCQfwfsi5VrQ8yKZ-UWmAEFg', vid: 'HvZt-nh9sGg', groups: ['world', 'europe'], lang: 'EN' },
  { id: 'euronews', name: 'Euronews', ch: 'UCSrZ3UV4jOidv8ppoVuvW9Q', vid: 'pykpO5kQJ98', groups: ['europe'], lang: 'EN' },
  { id: 'trt', name: 'TRT World', ch: 'UC7fWeaHhqgM4Ry-RMpM2YYw', vid: 'inJSphFFhaw', groups: ['world', 'mideast'], lang: 'EN' },
  { id: 'abc', name: 'ABC News Live', ch: 'UCBi2mrWuNuyYy4gbM6fU18Q', vid: 'OZ1osDTT_N4', groups: ['world', 'americas'], lang: 'EN' },
  { id: 'nbc', name: 'NBC News NOW', ch: 'UCeY0bbntWzzVIaj2z3QigXg', vid: 'k0GEj6r44RI', groups: ['americas'], lang: 'EN' },
  { id: 'bloomberg', name: 'Bloomberg Television', ch: 'UCIALMKvObZNtJ6AmdCLP7Lg', vid: 'QB5BNdBFujE', groups: ['business'], lang: 'EN' },
  { id: 'yahoofin', name: 'Yahoo Finance', ch: 'UCEAZeUIeJs0IjQiqTCdVSIg', vid: 'KQp-e_XQnDE', groups: ['business'], lang: 'EN' },
  { id: 'wion', name: 'WION', ch: 'UC_gUM8rL-Lrg6O3adPW9K1g', vid: '00aRi-yiWeg', groups: ['india', 'world'], lang: 'EN' },
  { id: 'ndtv', name: 'NDTV', ch: 'UCZFMm1mMw0F81Z37aaEzTUA', vid: 'ZXfUxtOd33c', groups: ['india'], lang: 'EN' },
  { id: 'indiatoday', name: 'India Today', ch: 'UCYPvAwZP8pZhSMW8qs7cVCw', vid: 'sYZtOFzM78M', groups: ['india'], lang: 'EN' },
  { id: 'timesnow', name: 'Times Now', ch: 'UC6RJ7-PaXg6TIH2BzZfTV7w', vid: 'IMzTACsa2bU', groups: ['india'], lang: 'EN' },
  { id: 'republic', name: 'Republic World', ch: 'UCwqusr8YDwM-3mEYTDeJHzw', vid: 'xvAZn8JtU30', groups: ['india'], lang: 'EN' },
  { id: 'aajtak', name: 'Aaj Tak', ch: 'UCt4t-jeY85JegMlZ-E5UWtA', vid: 'szLRTPCcgpc', groups: ['india'], lang: 'HI' },
  { id: 'alarabiya', name: 'Al Arabiya', ch: 'UCahpxixMCwoANAftn6IxkTg', vid: 'n7eQejkXbnM', groups: ['mideast'], lang: 'AR' },
  { id: 'skyarabia', name: 'Sky News Arabia', ch: 'UCIJXOvggjKtCagMfxvcCzAA', vid: 'ppgTP8xQQsM', groups: ['mideast'], lang: 'AR' },
  { id: 'nasa', name: 'NASA Live (ISS / NASA+)', ch: 'UCLA_DiR1FfKNvjuUpBHmylQ', vid: '-7rurBIgjgw', groups: ['space'], lang: 'EN' },
];

// ── link parsing ──────────────────────────────────────────────────────────────────────────────────────────────────
const YT_HOST = /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/i;
const BLOCKED = [/(^|\.)insecam\./i, /(^|\.)opentopia\.com$/i]; // directories of unsecured private cameras: never
export function parseLink(raw) {
  const s = String(raw || '').trim();
  if (!s) return { kind: 'bad', reason: 'empty link' };
  let u; try { u = new URL(/^[a-z][\w+.-]*:/i.test(s) ? s : 'https://' + s); } catch (_) { return { kind: 'bad', reason: 'not a web address' }; }
  if (!/^https?:$/.test(u.protocol)) return { kind: 'bad', reason: `${u.protocol} links are not allowed (only http and https)` };
  if (u.username || u.password) return { kind: 'bad', reason: 'remove the user name/password from the link (it would be stored in plain text)' };
  if (BLOCKED.some((r) => r.test(u.hostname))) return { kind: 'bad', reason: 'that site lists private cameras whose owners left them unsecured — not supported' };
  if (s.length > 2000) return { kind: 'bad', reason: 'link too long' };
  const href = u.href, path = u.pathname;
  if (YT_HOST.test(u.hostname)) {
    let id = null, m;
    if (/youtu\.be$/i.test(u.hostname)) id = path.slice(1, 12);
    else if (u.searchParams.get('v')) id = u.searchParams.get('v');
    else if ((m = /^\/(?:embed|live|shorts|v)\/([\w-]{11})/.exec(path))) id = m[1];
    if (id && /^[\w-]{11}$/.test(id) && id !== 'live_stream') return { kind: 'yt', id, href }; // "live_stream" is 11 characters too
    const ch = u.searchParams.get('channel') || (/^\/channel\/(UC[\w-]{22})/.exec(path) || [])[1];
    if (ch && /^UC[\w-]{22}$/.test(ch)) return { kind: 'ytch', ch, href };
    const h = (/^\/(@[\w.-]+)/.exec(path) || [])[1]; if (h) return { kind: 'ythandle', handle: h, href };
    return { kind: 'bad', reason: 'YouTube link without a video or channel — use Share → Copy link on the video' };
  }
  const p = path.toLowerCase();
  if (/\.m3u8$/.test(p) || /[?&](url|src)=[^&]*\.m3u8/i.test(u.search)) { const inner = /[?&](?:url|src)=([^&]*\.m3u8[^&]*)/i.exec(u.search); return { kind: 'hls', url: inner && !/\.m3u8$/.test(p) ? decodeURIComponent(inner[1]) : href, href }; }
  if (/\.(mp4|webm|ogv|mov)$/.test(p)) return { kind: 'video', url: href, href };
  if (/mjpe?g|axis-cgi\/mjpg|videostream\.cgi|video\.cgi|faststream/.test(p + u.search.toLowerCase())) return { kind: 'mjpeg', url: href, href };
  if (/\.(jpe?g|png|gif|webp|bmp)$/.test(p) || /snapshot|image\.cgi|still/.test(p)) return { kind: 'img', url: href, href };
  return { kind: 'page', url: href, href };
}
export const ytEmbed = (id, extra = '') => `https://www.youtube.com/embed/${id}?autoplay=1&mute=1&playsinline=1&rel=0&enablejsapi=1&origin=${encodeURIComponent(location.origin)}${extra}`;
export const ytChannelEmbed = (ch) => `https://www.youtube.com/embed/live_stream?channel=${ch}&autoplay=1&mute=1&playsinline=1&enablejsapi=1&origin=${encodeURIComponent(location.origin)}`;
export const ytWatch = (id) => `https://www.youtube.com/watch?v=${id}`;
export const ytChannelLive = (ch) => `https://www.youtube.com/channel/${ch}/live`;
export const ytThumb = (id) => `https://i.ytimg.com/vi/${id}/hqdefault_live.jpg`; // YouTube refreshes this frame while a stream is live
export const ytSearchLive = (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q + ' live cam')}&sp=EgJAAQ%253D%253D`;

// the playable source of a camera feed object (curated, CCTV layer or yours)
export function feedSource(f) {
  if (!f) return { kind: 'bad', reason: 'no feed' };
  const vid = String(f.resolvedVideoUrl || f.videoUrl || f.streamUrl || '').trim();
  if (vid) { const p = parseLink(/worldcams\.tv\/player\?url=/.test(vid) ? decodeURIComponent(vid.split('url=')[1]) : vid); if (p.kind !== 'bad') return { ...p, ch: f.ytChannel || p.ch || null }; }
  const img = f.url || f.fallbackUrl;
  if (img) {
    const p = parseLink(img); if (p.kind === 'bad') return p;
    const extra = { noBust: !!(f.noBust || f.refreshSec), refreshSec: f.refreshSec || null, snapshotAt: f.snapshotAt || null };
    return p.kind === 'page' ? { kind: 'img', url: p.url, href: p.href, ...extra } : p.kind === 'img' ? { ...p, ...extra } : p;
  }
  return { kind: 'bad', reason: 'no playable stream for this camera' };
}

// ── YouTube IFrame API (events: playing / errors) ─────────────────────────────────────────────────────────────────
let ytApiP = null;
function ytApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (ytApiP) return ytApiP;
  ytApiP = new Promise((res, rej) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { try { prev?.(); } catch (_) { /* ignore */ } res(window.YT); };
    const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; s.async = true;
    s.onerror = () => { ytApiP = null; rej(new Error('YouTube player API blocked')); };
    document.head.appendChild(s);
    setTimeout(() => rej(new Error('YouTube player API timeout')), 15000);
  });
  return ytApiP;
}
const YT_ERR = { 2: 'bad video ID', 5: 'HTML5 player error', 100: 'video removed, private or ended', 101: 'owner does not allow embedding', 150: 'not playable embedded (ended, removed, or the owner blocks embedding)', 153: 'player configuration (referrer) error' };

// ── HLS: hls.js first (fast), the browser's own HLS second (no CORS needed), the PC launcher's media proxy last ────
function proxyLoader() {
  const Base = window.Hls.DefaultConfig.loader;
  return class extends Base {
    load(ctx, cfg, cb) {
      const real = ctx.url; ctx.url = `/media?t=${encodeURIComponent(window.ZOPS_MEDIA || '')}&u=${encodeURIComponent(real)}`;
      const ok = cb.onSuccess; super.load(ctx, cfg, { ...cb, onSuccess: (r, st, c, n) => { r.url = real; c.url = real; ok(r, st, c, n); } });
    }
  };
}

// Mount a player for `src` (from feedSource / parseLink) into `host`. Returns { destroy }.
export function mountPlayer(host, src, { name = '', page = '', source = '' } = {}) {
  let dead = false, hls = null, timers = [], ytp = null;
  const wrap = document.createElement('div'); wrap.className = 'lplayer';
  const msg = document.createElement('div'); msg.className = 'lmsg'; msg.hidden = true;
  const foot = document.createElement('div'); foot.className = 'hint lfoot';
  host.innerHTML = ''; host.appendChild(wrap); host.appendChild(msg); host.appendChild(foot);
  const say = (html) => { if (dead) return; msg.innerHTML = html; msg.hidden = !html; };
  const open = (href, label = 'Open in browser') => href ? `<a target="_blank" rel="noopener" href="${esc(href)}">${label} ↗</a>` : '';
  const insecure = (u) => /^http:/i.test(u) && location.protocol === 'https:';
  const setFoot = (kind, href) => { foot.innerHTML = `${esc(name)}${name ? ' · ' : ''}${kind}${source ? ' · ' + esc(source) : ''}${page ? ' · ' + open(page, 'source') : ''} · ${open(href)}`; };

  if (src.kind === 'yt' || src.kind === 'ytch') {
    // try in order: the video ID we have → (PC) the channel's live video looked up now → YouTube's channel live embed
    const ch = src.ch, cands = [];
    if (src.id) cands.push({ label: src.kind === 'ytch' ? 'YouTube live' : 'YouTube live', url: () => ytEmbed(src.id), watch: ytWatch(src.id) });
    if (ch && hasProxy()) cands.push({ label: 'YouTube · the channel’s current live stream', url: () => resolveLive(ch).then((id) => (id && id !== src.id ? ytEmbed(id) : null)), watch: ytChannelLive(ch) });
    if (ch) cands.push({ label: 'YouTube · the channel’s live stream', url: () => ytChannelEmbed(ch), watch: ytChannelLive(ch) });
    let idx = -1, started = false, lastWhy = '';
    const next = async (why) => {
      if (dead) return; if (why) lastWhy = why;
      idx++; const c = cands[idx];
      if (!c) { say(`This stream won't play here${lastWhy ? ': ' + esc(lastWhy) : ''}. ${open(cands[0]?.watch || src.href, 'Open on YouTube')}`); return; }
      let url = null; try { url = await c.url(); } catch (_) { url = null; }
      if (dead) return; if (!url) { next(); return; }
      try { ytp?.destroy?.(); } catch (_) { /* ignore */ }
      wrap.innerHTML = ''; started = false;
      const ifr = document.createElement('iframe'); ifr.className = 'player';
      ifr.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen'; ifr.allowFullscreen = true; ifr.referrerPolicy = 'strict-origin-when-cross-origin'; ifr.src = url;
      wrap.appendChild(ifr); setFoot(c.label + (idx ? ' (the first one had ended)' : ''), c.watch);
      const mine = idx;
      ytApi().then((YT) => {
        if (dead || mine !== idx) return;
        ytp = new YT.Player(ifr, { events: {
          onStateChange: (ev) => { if (ev.data === 1 || ev.data === 3) { started = true; say(''); } },
          onError: (ev) => { if (mine === idx) next(YT_ERR[ev.data] || 'YouTube error ' + ev.data); },
        } });
      }).catch(() => { /* the embed still plays without the API */ });
    };
    timers.push(setTimeout(() => { if (!started) say(`Not playing yet — the stream may be offline. Tap ▶ in the player, or ${open(cands[Math.max(0, idx)]?.watch || src.href, 'open it on YouTube')}.`); }, 25000));
    next();
  } else if (src.kind === 'ythandle') {
    say(`Resolving ${esc(src.handle)}…`);
    resolveHandle(src.handle).then((ch) => { if (dead) return; const c = mountPlayer(host, { kind: 'ytch', ch, href: src.href }, { name, page }); destroy = c.destroy; })
      .catch((e) => say(`Could not find the channel behind ${esc(src.handle)} (${esc(e.message)}). Open the live video and use Share → Copy link, or paste the /channel/UC… address. ${open(src.href, 'Open on YouTube')}`));
  } else if (src.kind === 'hls' || src.kind === 'video') {
    const v = document.createElement('video'); v.className = 'player'; v.muted = true; v.autoplay = true; v.playsInline = true; v.controls = true; v.setAttribute('playsinline', '');
    wrap.appendChild(v); setFoot(src.kind === 'hls' ? 'live stream (HLS)' : 'video file', src.href || src.url);
    if (insecure(src.url)) say('This is an http:// (unencrypted) stream; the Android app blocks those inside the app. ' + open(src.url));
    const native = () => { if (dead) return; try { hls?.destroy(); } catch (_) { /* ignore */ } hls = null; v.src = src.url; };
    let started = false; v.addEventListener('playing', () => { started = true; say(''); });
    timers.push(setTimeout(() => { if (!started) say(`No picture yet — the camera may be offline or slow. ${open(src.url, 'Try it in the browser')}`); }, 30000));
    v.addEventListener('error', () => { if (!hls && !started) say(`The stream could not be played (${esc(v.error?.message || 'error ' + (v.error?.code || ''))}). ${open(src.url, 'Try it in the browser')}`); });
    if (src.kind === 'hls' && window.Hls?.isSupported()) {
      const start = (viaProxy) => {
        const H = window.Hls; hls = new H({ lowLatencyMode: true, ...(viaProxy ? { loader: proxyLoader() } : {}) });
        hls.on(H.Events.ERROR, (e, d) => {
          if (!d.fatal || dead) return;
          if (d.type === H.ErrorTypes.NETWORK_ERROR && !started) {
            if (!viaProxy && hasProxy() && window.ZOPS_MEDIA) { hls.destroy(); start(true); return; } // PC: through the launcher (no CORS)
            if (v.canPlayType('application/vnd.apple.mpegurl')) { native(); return; } // browser's own HLS (no CORS)
          }
          if (d.type === H.ErrorTypes.MEDIA_ERROR) { hls.recoverMediaError(); return; }
          say(`Stream error: ${esc(d.details)}. ${open(src.url, 'Try it in the browser')}`);
        });
        hls.loadSource(src.url); hls.attachMedia(v);
      };
      start(false);
    } else native();
  } else if (src.kind === 'mjpeg' || src.kind === 'img') {
    const im = document.createElement('img'); im.className = 'player'; im.alt = name; im.referrerPolicy = 'no-referrer';
    const bust = src.kind === 'img' && !src.noBust, every = bust ? 5 : src.refreshSec || 0;
    const load = () => { if (!dead) im.src = bust || (every && im.src) ? src.url + (src.url.includes('?') ? '&' : '?') + 't=' + Date.now() : src.url; };
    im.onerror = () => say(`The camera did not return a picture. ${open(src.url)}`); im.onload = () => say('');
    load(); if (src.kind === 'img' && every) timers.push(setInterval(load, every * 1000));
    const when = src.snapshotAt ? new Date(src.snapshotAt).toLocaleString() : '';
    wrap.appendChild(im);
    setFoot(src.kind === 'mjpeg' ? 'live MJPEG stream' : bust ? 'still image, refreshed every 5 s' : src.refreshSec ? `still image; the source updates it about every ${Math.max(1, Math.round(src.refreshSec / 60))} min` : `snapshot${when ? ' taken ' + when : ''}`, src.href || src.url);
    if (insecure(src.url)) say('This is an http:// (unencrypted) camera; the Android app blocks those inside the app. ' + open(src.url));
  } else if (src.kind === 'page') {
    // any other site: sandboxed (it can run its player, but cannot navigate the app, open pop-ups or downloads)
    const ifr = document.createElement('iframe'); ifr.className = 'player';
    ifr.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
    ifr.allow = 'autoplay; fullscreen; picture-in-picture'; ifr.referrerPolicy = 'strict-origin-when-cross-origin'; ifr.src = src.url;
    wrap.appendChild(ifr); setFoot('web page (sandboxed) — if it stays blank the site refuses to be shown inside other apps', src.url);
    if (insecure(src.url)) say('This is an http:// page; the Android app blocks those inside the app. ' + open(src.url));
  } else say(esc(src.reason || 'Nothing to play.'));

  let destroy = () => { dead = true; timers.forEach((t) => { clearTimeout(t); clearInterval(t); }); try { hls?.destroy(); } catch (_) { /* ignore */ } try { ytp?.destroy?.(); } catch (_) { /* ignore */ } host.innerHTML = ''; };
  return { destroy: () => destroy() };
}

// channel → its live video right now (PC only: through the launcher; YouTube blocks this lookup elsewhere)
const liveCache = new Map();
export async function resolveLive(ch) {
  const c = liveCache.get(ch); if (c && Date.now() - c.t < 10 * 60e3) return c.id;
  const t = await getText(`https://www.youtube.com/channel/${ch}/live`, { timeout: 15000, preferNative: false });
  const m = /<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})"/.exec(t), id = m && /"isLive(?:Now)?":true/.test(t) ? m[1] : null;
  liveCache.set(ch, { id, t: Date.now() }); return id;
}
// @handle → channel ID (PC: through the launcher; elsewhere YouTube blocks the lookup)
const handleCache = new Map();
async function resolveHandle(h) {
  if (handleCache.has(h)) return handleCache.get(h);
  const t = await getText(`https://www.youtube.com/${h}`, { timeout: 15000 });
  const ch = (/"externalId":"(UC[\w-]{22})"/.exec(t) || /<meta itemprop="identifier" content="(UC[\w-]{22})"/.exec(t) || /"browseId":"(UC[\w-]{22})"/.exec(t) || [])[1];
  if (!ch) throw new Error('not found');
  handleCache.set(h, ch); return ch;
}

// ── your cameras ──────────────────────────────────────────────────────────────────────────────────────────────────
export function addMyCam({ name, url, lat, lon }) {
  const p = parseLink(url); if (p.kind === 'bad') throw new Error(p.reason);
  const cam = { id: 'my' + Date.now().toString(36), name: String(name || '').trim().slice(0, 80) || defaultName(p), url: p.href || p.url, added: Date.now() };
  if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) { cam.lat = lat; cam.lon = lon; }
  S.myCams = [cam, ...(S.myCams || [])].slice(0, 200); saveSettings();
  return cam;
}
export function removeMyCam(id) { S.myCams = (S.myCams || []).filter((c) => c.id !== id); saveSettings(); }
function defaultName(p) { try { return p.kind === 'yt' ? 'YouTube ' + p.id : p.kind === 'ytch' ? 'YouTube channel' : new URL(p.href || p.url).hostname; } catch (_) { return 'My camera'; } }
// your cameras as feed objects (same shape as the curated ones)
export const myCamFeeds = () => (S.myCams || []).map((c) => ({ id: c.id, name: c.name, videoUrl: c.url, lat: c.lat, lng: c.lon, provider: 'Added by you', mine: true }));
