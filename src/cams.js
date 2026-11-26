// CAMS → camera wall: the public cameras of the searched area (or around the map centre) as live tiles.
import { S } from './store.js';
import { esc, haversineKm } from './util.js';
import { inBox, boxAround, boxCenter } from './area.js';
import { isHlsStreamUrl, isYoutubeEmbedUrl, getEffectiveCameraVideoUrl } from './ge/services/cctvFeeds.js';

const MAX_TILES = 24;
const ytId = (u) => (/(?:embed\/|v=|youtu\.be\/)([\w-]{11})/.exec(u || '') || [])[1] || null;

export function camsFor(b) {
  const all = [...(S.data.layers.cctv?.items || []), ...(S.data.layers.traffic?.items || []).filter((x) => x.cam)];
  const c = boxCenter(b), seen = new Set();
  const key = (x) => x.raw?.url || x.raw?.videoUrl || x.raw?.streamUrl || `${x.name}@${x.lat.toFixed(4)},${x.lon.toFixed(4)}`; // the traffic layer repeats CCTV cameras
  return all.filter((x) => x.cam && inBox(b, x.lat, x.lon) && !seen.has(key(x)) && seen.add(key(x)))
    .sort((p, q) => haversineKm(c.lat, c.lon, p.lat, p.lon) - haversineKm(c.lat, c.lon, q.lat, q.lon));
}

function tile(x, dKm) {
  const f = x.raw || {}, vid = getEffectiveCameraVideoUrl(f) || f.videoUrl, img = f.url || f.fallbackUrl;
  let kind = 'Still', src = '';
  if (vid && isYoutubeEmbedUrl(vid)) { kind = 'YouTube live'; const id = ytId(vid); src = id ? `https://img.youtube.com/vi/${id}/hqdefault.jpg` : ''; }
  else if (vid && isHlsStreamUrl(vid)) kind = 'Live stream';
  else if (img) { const bust = !f.noBust && !f.refreshSec; src = bust ? `${img}${img.includes('?') ? '&' : '?'}t=${Math.floor(Date.now() / 15000)}` : img; }
  const refresh = src && kind === 'Still' && !f.noBust && !f.refreshSec ? ` data-wall="${esc(img)}"` : '';
  return `<button class="camtile${src ? '' : ' noimg'}" data-k="ge" data-id="${esc(x.id)}" title="${esc(x.name)}">${src ? `<img src="${esc(src)}" alt="" loading="lazy"${refresh} onerror="this.parentNode.classList.add('noimg');this.remove()">` : '▶ Open to play'}<i class="kind">${kind}${dKm !== undefined ? ' · ' + (dKm < 10 ? dKm.toFixed(1) : Math.round(dKm).toLocaleString()) + ' km' : ''}</i><span>${esc(x.name)}</span></button>`;
}

export function renderCams(el, viewBox) {
  if (!S.geLayers.cctv) {
    el.innerHTML = '<div class="hint">The CCTV layer is off. Turn it on to load the public camera networks (traffic, weather and city cameras).</div><div class="seg"><button data-cams="on">Turn on CCTV</button></div>';
    return;
  }
  const st = S.status['ge:cctv'];
  if (!S.data.layers.cctv?.items) { el.innerHTML = `<div class="dim">${st?.state === 'error' ? 'Camera feeds unreachable: ' + esc(st.msg || '') : 'Loading camera networks…'}</div>`; return; }
  const area = S.camArea || (S.area ? { name: S.area.name, bbox: S.area.bbox } : viewBox ? { name: 'the map view', bbox: viewBox } : { name: '100 km around you', bbox: boxAround(S.observer.lat, S.observer.lon, 100) });
  const list = camsFor(area.bbox), c = boxCenter(area.bbox);
  let shown = list.slice(0, MAX_TILES), note;
  if (list.length) note = `${shown.length} of ${list.length.toLocaleString()} cameras in ${esc(area.name)}, nearest to its centre first. Tap one to open it with its details.`;
  else {
    // nothing inside: show the nearest cameras anywhere, with their distance
    const all = camsFor({ s: -90, n: 90, w: -180, e: 180 });
    shown = all.map((x) => [x, haversineKm(c.lat, c.lon, x.lat, x.lon)]).sort((p, q) => p[1] - q[1]).slice(0, MAX_TILES).map(([x]) => x);
    note = `No public cameras inside ${esc(area.name)}: the open networks Zenith Ops reads cover California, Ontario, Alberta, London, Finland, Singapore and ${''}hundreds of world webcams, and none are in this area. These are the ${shown.length} nearest, with their distance. A YouTube key (Setup → Keys) adds live streams found worldwide.`;
  }
  el.innerHTML = `<div class="seg"><button data-cams="area" ${S.area ? '' : 'disabled'}>Searched area</button><button data-cams="view">Map view</button><button data-cams="me">Around me</button></div>
    <div class="hint">${note}</div>
    <div class="camwall">${shown.map((x) => tile(x, list.length ? undefined : haversineKm(c.lat, c.lon, x.lat, x.lon))).join('')}</div>
    <div class="hint">Stills refresh every 15 s while this panel is open; Finnish road cameras update about every 10 min at the source. ${(S.data.layers.cctv.items.length).toLocaleString()} cameras loaded in total.</div>`;
}

// keep still tiles fresh while the wall is open
setInterval(() => {
  if (!document.querySelector('#drawer-cams.open')) return;
  document.querySelectorAll('img[data-wall]').forEach((im) => { const u = im.dataset.wall; im.src = u + (u.includes('?') ? '&' : '?') + 't=' + Date.now(); });
}, 15000);
