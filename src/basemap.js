// Base maps for every view — no API key anywhere. Street / dark / light / satellite / hybrid / OpenStreetMap raster tiles
// (Web Mercator XYZ) drawn onto ANY projection: the flat map (Mercator or equirectangular), the 3-D globe (each tile is
// cut into small cells and every cell is mapped onto the sphere with its own affine transform) and the City 3D ground
// (the same, through the 3-D camera).
import { S } from './store.js';
import { clamp } from './util.js';

// CARTO basemaps were dropped in 5.3.1: on 22 Dec 2026 every CARTO tile came back as an "API KEY REQUIRED" picture.
// Esri's ArcGIS Online basemaps and OpenStreetMap's own tiles load without a key (checked the same day from the owner's
// PC). Deepest zoom with data at Kolkata that day: Esri Canvas (dark / light gray) 16, Esri World Street Map 17,
// Esri World Imagery 19 — deeper zooms enlarge the last level instead of showing "Map data not yet available".
const ARC = (svc) => (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/${svc}/MapServer/tile/${z}/${y}/${x}`;
const ESRI = 'Esri, HERE, Garmin, © OpenStreetMap contributors';
export const BASEMAPS = {
  hud: { name: 'HUD', note: 'outlines only (no map tiles)' },
  dark: { name: 'Dark', sea: '#232227', south: '#3f3f41', max: 16, tile: ARC('Canvas/World_Dark_Gray_Base'), labels: ARC('Canvas/World_Dark_Gray_Reference'), attr: ESRI, note: 'dark grey streets + labels' },
  streets: { name: 'Streets', sea: '#9adaf3', south: '#ffffff', max: 17, tile: ARC('World_Street_Map'), attr: ESRI, note: 'street map' },
  light: { name: 'Light', sea: '#d0cfd4', south: '#efefef', max: 16, tile: ARC('Canvas/World_Light_Gray_Base'), labels: ARC('Canvas/World_Light_Gray_Reference'), attr: ESRI, note: 'light grey streets + labels' },
  satellite: { name: 'Satellite', sea: '#043d50', south: '#f5f8ff', max: 19, tile: ARC('World_Imagery'), attr: 'Imagery © Esri, Maxar, Earthstar Geographics', note: 'satellite / aerial photos' },
  hybrid: { name: 'Hybrid', sea: '#043d50', south: '#f5f8ff', max: 19, tile: ARC('World_Imagery'), labels: (z, x, y) => `https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/${z}/${y}/${x}`, attr: 'Imagery © Esri, Maxar, Earthstar Geographics · labels © Esri', note: 'satellite + place names' },
  topo: { name: 'Topo', sea: '#b8e6fd', south: '#ffffff', max: 17, tile: ARC('World_Topo_Map'), attr: ESRI, note: 'terrain + streets' },
  osm: { name: 'OSM', sea: '#aad3df', south: '#f2efe9', max: 19, tile: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`, attr: '© OpenStreetMap contributors', note: 'OpenStreetMap standard' },
};
export const baseOn = () => { const b = BASEMAPS[S.base]; return b && b.tile ? b : null; };

// one tile cache for every view; a newly arrived tile asks all views to redraw
const cache = new Map();
export function tileImg(url) {
  let t = cache.get(url);
  if (!t) {
    t = { img: new Image(), ok: false };
    t.img.decoding = 'async'; t.img.crossOrigin = 'anonymous'; // every tile host used sends CORS headers (checked 22 Dec 2026), so canvases stay readable
    t.img.onload = () => { t.ok = true; window.dispatchEvent(new Event('zops:tile')); };
    t.img.onerror = () => { t.bad = true; };
    t.img.src = url;
    cache.set(url, t);
    if (cache.size > 700) cache.delete(cache.keys().next().value);
  } else if (cache.size > 300) { cache.delete(url); cache.set(url, t); } // recently used stays
  return t;
}

export const tileLon = (x, z) => (x / 2 ** z) * 360 - 180;
export const tileLat = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
const lat2y = (lat, z) => { const r = clamp(lat, -85.0511, 85.0511) * Math.PI / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z; };

// the loaded image covering tile (z,x,y): the tile itself, else an enlarged part of a loaded parent (up to 4 levels up)
function source(tileFn, z, x, y) {
  const t = tileImg(tileFn(z, x, y));
  if (t.ok) return { img: t.img, sx: 0, sy: 0, s: t.img.naturalWidth || 256 };
  for (let up = 1; up <= 4 && z - up >= 0; up++) {
    const f = 2 ** up, p = cache.get(tileFn(z - up, Math.floor(x / f), Math.floor(y / f)));
    if (p?.ok) { const W = p.img.naturalWidth || 256, s = W / f; return { img: p.img, sx: (x % f) * s, sy: (y % f) * s, s }; }
  }
  return null;
}

// Draw tiles of zoom z covering `bounds` ({s, w, n, e}, e may exceed 180) through `project(lon, lat) → [x, y] | null`.
// n = cells per tile side (1 is exact for Mercator; the globe needs more). maxJump drops cells torn across a map edge.
export function drawTileMesh(ctx, project, { z, bounds, tileFn, n = 1, dpr = 1, alpha = 1, maxTiles = 64, maxJump = Infinity }) {
  let x0, x1, y0, y1;
  for (;;) {
    x0 = Math.floor(((bounds.w + 180) / 360) * 2 ** z); x1 = Math.floor(((bounds.e + 180) / 360) * 2 ** z - 1e-9);
    y0 = Math.max(0, Math.floor(lat2y(bounds.n, z))); y1 = Math.min(2 ** z - 1, Math.floor(lat2y(bounds.s, z)));
    if ((x1 - x0 + 1) * (y1 - y0 + 1) <= maxTiles || z <= 1) break;
    z--; // too many tiles on screen: one zoom level coarser
  }
  const N = 2 ** z; let drawn = 0;
  ctx.save(); ctx.globalAlpha = alpha; ctx.imageSmoothingEnabled = true;
  for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
    const xw = ((tx % N) + N) % N, src = source(tileFn, z, xw, ty); if (!src) continue;
    const cs = src.s / n, lonAt = (i) => tileLon(tx + i / n, z), latAt = (j) => tileLat(ty + j / n, z);
    // project the (n+1)² cell corners once
    const P = []; for (let j = 0; j <= n; j++) { const row = []; const la = latAt(j); for (let i = 0; i <= n; i++) row.push(project(lonAt(i), la)); P.push(row); }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = P[j][i], b = P[j][i + 1], c = P[j + 1][i], d = P[j + 1][i + 1];
      if (!a || !b || !c || !d) continue;
      if (Math.abs(b[0] - a[0]) > maxJump || Math.abs(c[1] - a[1]) > maxJump) continue;
      // best affine fit of the cell (mean of opposite edges); the overlap covers the misfit of cells that are trapezoids near the poles
      const ux = (b[0] - a[0] + d[0] - c[0]) / 2, uy = (b[1] - a[1] + d[1] - c[1]) / 2, vx = (c[0] - a[0] + d[0] - b[0]) / 2, vy = (c[1] - a[1] + d[1] - b[1]) / 2;
      const ox = (a[0] + b[0] + c[0] + d[0]) / 4 - (ux + vx) / 2, oy = (a[1] + b[1] + c[1] + d[1]) / 4 - (uy + vy) / 2;
      const off = Math.hypot(a[0] - b[0] - c[0] + d[0], a[1] - b[1] - c[1] + d[1]) / 4;
      const m11 = ux / cs, m12 = uy / cs, m21 = vx / cs, m22 = vy / cs;
      const sx = src.sx + i * cs, sy = src.sy + j * cs, over = 0.8 + off; // screen px of overlap
      const px = Math.min(cs, over / Math.max(1e-6, Math.hypot(m11, m12))), py = Math.min(cs, over / Math.max(1e-6, Math.hypot(m21, m22)));
      ctx.setTransform(dpr * m11, dpr * m12, dpr * m21, dpr * m22, dpr * (ox - m11 * sx - m21 * sy), dpr * (oy - m12 * sx - m22 * sy));
      ctx.drawImage(src.img, sx, sy, cs, cs, sx - px, sy - py, cs + 2 * px, cs + 2 * py);
      drawn++;
    }
  }
  ctx.restore();
  return drawn;
}

// zoom level whose tiles match the screen: world circumference in pixels / 256
export const zoomFor = (worldPx, maxZ, bias = 0.25) => clamp(Math.round(Math.log2(Math.max(256, worldPx) / 256) + bias), 1, maxZ);
