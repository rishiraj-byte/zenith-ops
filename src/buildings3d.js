// Parametric 3D buildings for City 3D. Each building is generated from its OpenStreetMap "Simple 3D Buildings" tags:
//   height (top of roof) · min_height / building:min_level (floating parts, overhangs, bridges) · building:levels ·
//   roof:shape · roof:height / roof:levels · roof:direction · roof:orientation · building:colour / roof:colour ·
//   building:material / roof:material
// plus the view's own parameters (floor height, height scale). Untagged values are filled by stated defaults and the
// building is marked "estimated". Roof shapes drawn exactly: flat, skillion, pyramidal, dome; gabled and hipped exactly
// on four-cornered footprints. Approximations (stated in the building info): gabled/hipped on other footprints →
// pyramidal; gambrel → gabled; half-hipped and mansard → hipped; onion and round → dome.
// Coordinates: x east, y north, z up, metres; footprints counter-clockwise (outward wall normals).

export const PARAM_DEFAULTS = { style: 'param', levelH: 3.2, scale: 1, roofs: true, floors: true, colour: 'osm' };
const num = (v) => { const m = /^\s*(-?[\d.]+)\s*(m|ft|')?/.exec(String(v ?? '')); if (!m) return NaN; const x = parseFloat(m[1]); return m[2] === 'ft' || m[2] === "'" ? x * 0.3048 : x; };
const ROOF_ALIAS = { gambrel: 'gabled', saltbox: 'gabled', 'half-hipped': 'hipped', half_hipped: 'hipped', mansard: 'hipped', 'side_hipped': 'hipped', onion: 'dome', round: 'dome', cone: 'pyramidal', pyramid: 'pyramidal', lean_to: 'skillion', 'lean-to': 'skillion', shed: 'skillion' };
const PITCHED = new Set(['gabled', 'hipped', 'pyramidal', 'skillion', 'dome']);
const TYPE_H = (b) => (/^(house|detached|bungalow|semidetached_house|terrace|hut|cabin|farm)$/.test(b) ? 7 : /^(garage|garages|shed|kiosk|carport|roof|service)$/.test(b) ? 3 : /^(apartments|office|commercial|hotel|hospital)$/.test(b) ? 18 : 9);

// ── footprint helpers ──────────────────────────────────────────────────────────────────────────────────────────────
export function centroid(pts) { let x = 0, y = 0; for (const p of pts) { x += p[0]; y += p[1]; } return [x / pts.length, y / pts.length]; }
// minimum-area oriented rectangle (rotating the footprint's own edge directions): long axis angle + side lengths
export function obb(pts) {
  let best = null;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length], a = Math.atan2(q[1] - p[1], q[0] - p[0]), c = Math.cos(a), s = Math.sin(a);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const r of pts) { const u = r[0] * c + r[1] * s, v = -r[0] * s + r[1] * c; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) best = { area, a, L: u1 - u0, W: v1 - v0 };
  }
  if (best.W > best.L) best = { ...best, a: best.a + Math.PI / 2, L: best.W, W: best.L };
  return best; // a = direction of the long side
}

// ── parameters of one building ────────────────────────────────────────────────────────────────────────────────────
export function buildingSpec(tags, pts, P = PARAM_DEFAULTS) {
  const t = tags || {}, lh = P.levelH || 3.2, est = [];
  let shape = String(t['roof:shape'] || 'flat').toLowerCase().trim(); const tagged = shape;
  shape = ROOF_ALIAS[shape] || shape; if (!['flat', ...PITCHED].includes(shape)) shape = 'flat';
  const box = obb(pts), short = Math.max(1, box.W);
  const levels = num(t['building:levels']), minLevel = num(t['building:min_level']);
  let minH = num(t.min_height); if (!(minH >= 0)) minH = minLevel > 0 ? minLevel * lh : 0;
  let roofH = shape === 'flat' ? 0 : num(t['roof:height']);
  if (shape !== 'flat' && !(roofH >= 0)) { const rl = num(t['roof:levels']); if (rl > 0) roofH = rl * lh; else { roofH = shape === 'dome' ? short / 2 : Math.min(12, Math.max(1.5, short * 0.35)); est.push('roof height'); } }
  let total = num(t.height), wallTop;
  if (total > 0) wallTop = total - roofH;
  else if (levels > 0) { wallTop = (minLevel > 0 ? 0 : minH) + levels * lh; total = wallTop + roofH; }
  else { wallTop = Math.max(minH + lh, TYPE_H(String(t.building || t['building:part'] || ''))); total = wallTop + roofH; est.push('height'); }
  wallTop = Math.max(minH + 1, wallTop); total = Math.max(total, wallTop);
  roofH = total - wallTop;
  const floors = levels > 0 ? Math.round(levels) : Math.max(1, Math.round((wallTop - minH) / lh));
  return {
    minH, wallTop, total, roofH, shape, taggedShape: tagged, floors, est, box,
    dir: Number.isFinite(num(t['roof:direction'])) ? num(t['roof:direction']) : null, across: t['roof:orientation'] === 'across',
    colour: t['building:colour'] || null, roofColour: t['roof:colour'] || null, material: t['building:material'] || null, roofMaterial: t['roof:material'] || null,
    approx: tagged !== shape ? `${tagged} drawn as ${shape}` : null,
  };
}

// ── mesh: walls + roof faces (each with an outward normal) ───────────────────────────────────────────────────────
const nrm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
function faceN(v) { // Newell normal of a planar polygon
  let n = [0, 0, 0];
  for (let i = 0; i < v.length; i++) { const a = v[i], b = v[(i + 1) % v.length]; n[0] += (a[1] - b[1]) * (a[2] + b[2]); n[1] += (a[2] - b[2]) * (a[0] + b[0]); n[2] += (a[0] - b[0]) * (a[1] + b[1]); }
  return nrm(n);
}

export function buildMesh(pts, spec, P = PARAM_DEFAULTS) {
  const k = P.scale || 1, minH = spec.minH * k, top = spec.wallTop * k, peak = spec.total * k, n = pts.length;
  const c = centroid(pts);
  const walls = [], roof = [], eave = new Array(n).fill(top);
  const roofsOn = P.roofs !== false && P.style !== 'blocks';
  let shape = roofsOn ? spec.shape : 'flat';
  if ((shape === 'gabled' || shape === 'hipped') && n !== 4) shape = 'pyramidal';
  const rp = (p, z) => [p[0], p[1], z];
  if (shape === 'flat' || peak - top < 0.2) roof.push({ v: pts.map((p) => rp(p, roofsOn ? peak : top)), roof: true });
  else if (shape === 'skillion') {
    const a = spec.dir != null ? (90 - spec.dir) * Math.PI / 180 : spec.box.a + Math.PI / 2; // slope falls towards roof:direction
    const dx = Math.cos(a), dy = Math.sin(a), u = pts.map((p) => p[0] * dx + p[1] * dy), u0 = Math.min(...u), u1 = Math.max(...u), span = u1 - u0 || 1;
    pts.forEach((p, i) => { eave[i] = top + (peak - top) * (1 - (u[i] - u0) / span); });
    roof.push({ v: pts.map((p, i) => rp(p, eave[i])), roof: true });
  } else if (shape === 'pyramidal') {
    const apex = [c[0], c[1], peak];
    for (let i = 0; i < n; i++) roof.push({ v: [rp(pts[i], top), rp(pts[(i + 1) % n], top), apex], roof: true });
  } else if (shape === 'dome') {
    const rings = 5; let prev = pts.map((p) => rp(p, top));
    for (let r = 1; r <= rings; r++) {
      const f = (r / rings) * Math.PI / 2, s = Math.cos(f), z = top + (peak - top) * Math.sin(f);
      const ring = r === rings ? null : pts.map((p) => [c[0] + (p[0] - c[0]) * s, c[1] + (p[1] - c[1]) * s, z]);
      for (let i = 0; i < n; i++) { const j = (i + 1) % n; roof.push({ v: ring ? [prev[i], prev[j], ring[j], ring[i]] : [prev[i], prev[j], [c[0], c[1], peak]], roof: true }); }
      prev = ring;
    }
  } else { // gabled / hipped on a four-cornered footprint
    const A = spec.box.a + (spec.across ? Math.PI / 2 : 0);
    const ax = [Math.cos(A), Math.sin(A)], along = (i) => { const p = pts[i], q = pts[(i + 1) % 4]; const ex = q[0] - p[0], ey = q[1] - p[1], l = Math.hypot(ex, ey) || 1; return Math.abs((ex * ax[0] + ey * ax[1]) / l); };
    const s0 = along(0) + along(2) >= along(1) + along(3) ? 1 : 0; // edges s0 and s0+2 run across the ridge (gable ends)
    const e1 = [s0, (s0 + 1) % 4], e2 = [(s0 + 2) % 4, (s0 + 3) % 4];
    const mid = (e) => [(pts[e[0]][0] + pts[e[1]][0]) / 2, (pts[e[0]][1] + pts[e[1]][1]) / 2];
    let m1 = mid(e1), m2 = mid(e2);
    if (shape === 'hipped') {
      const len = Math.hypot(m2[0] - m1[0], m2[1] - m1[1]) || 1, half = Math.hypot(pts[e1[1]][0] - pts[e1[0]][0], pts[e1[1]][1] - pts[e1[0]][1]) / 2, f = Math.min(0.45, half / len);
      const d = [m2[0] - m1[0], m2[1] - m1[1]]; m1 = [m1[0] + d[0] * f, m1[1] + d[1] * f]; m2 = [m2[0] - d[0] * f, m2[1] - d[1] * f];
    }
    const R1 = [m1[0], m1[1], peak], R2 = [m2[0], m2[1], peak], P0 = (i) => rp(pts[i], top);
    // roof planes along the two long sides, then the two ends (vertical gables, or sloped hips)
    roof.push({ v: [P0(e1[1]), P0(e2[0]), R2, R1], roof: true }, { v: [P0(e2[1]), P0(e1[0]), R1, R2], roof: true });
    if (shape === 'hipped') roof.push({ v: [P0(e1[0]), P0(e1[1]), R1], roof: true }, { v: [P0(e2[0]), P0(e2[1]), R2], roof: true });
    else walls.push({ v: [P0(e1[0]), P0(e1[1]), R1], gable: true }, { v: [P0(e2[0]), P0(e2[1]), R2], gable: true });
  }
  for (let i = 0; i < n; i++) { const p = pts[i], q = pts[(i + 1) % n], j = (i + 1) % n; walls.push({ v: [rp(p, minH), rp(q, minH), rp(q, eave[j]), rp(p, eave[i])], wall: true, i }); }
  if (minH > 0.5) roof.push({ v: pts.map((p) => rp(p, minH)).reverse(), under: true });
  // walls and gable ends stand on a footprint edge: outward normal straight from the counter-clockwise edge direction
  // (robust for L-shaped and other concave footprints); roof faces always face up, the underside of a raised part down
  for (const f of walls) { const p = f.v[0], q = f.v[1], ex = q[0] - p[0], ey = q[1] - p[1], l = Math.hypot(ex, ey) || 1; f.n = [ey / l, -ex / l, 0]; }
  for (const f of roof) { f.n = faceN(f.v); if (f.under ? f.n[2] > 0 : f.n[2] < 0) f.n = f.n.map((x) => -x); }
  return { walls, roof, top, minH, peak, floors: spec.floors, shape };
}

// ── colours ─────────────────────────────────────────────────────────────────────────────────────────────────────
const MAT = { brick: [178, 89, 58], concrete: [185, 182, 174], glass: [127, 169, 196], metal: [167, 173, 179], steel: [154, 163, 171], wood: [155, 107, 67], timber_framing: [201, 180, 138], stone: [201, 185, 154], sandstone: [216, 192, 138], plaster: [226, 220, 207], cement_block: [170, 168, 160], mirror: [140, 175, 200] };
const RMAT = { roof_tiles: [160, 68, 44], tiles: [160, 68, 44], slate: [79, 85, 96], metal: [139, 147, 155], copper: [96, 150, 120], thatch: [181, 154, 94], concrete: [154, 152, 144], glass: [143, 184, 208], grass: [95, 127, 69], asphalt: [74, 74, 74], tar_paper: [63, 63, 63], eternit: [150, 150, 145], gravel: [140, 136, 128] };
export function typeColour(b) {
  b = String(b || '');
  if (/^(house|detached|bungalow|semidetached_house|terrace|apartments|residential|dormitory|hut|cabin)$/.test(b)) return [205, 191, 168];
  if (/^(commercial|office|retail|supermarket|hotel|kiosk)$/.test(b)) return [169, 184, 198];
  if (/^(industrial|warehouse|factory|manufacture|storage_tank|hangar)$/.test(b)) return [168, 164, 156];
  if (/^(school|university|college|hospital|public|civic|government|church|mosque|temple|cathedral|chapel|train_station|transportation)$/.test(b)) return [194, 181, 155];
  return [184, 180, 171];
}
const cssCache = new Map(); let cv = null;
export function cssRgb(str) { // any CSS colour OSM may hold ("#aabbcc", "white", "rgb(...)") → [r,g,b] or null
  if (!str) return null; const k = String(str).trim().toLowerCase(); if (cssCache.has(k)) return cssCache.get(k);
  let out = null;
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/.exec(k);
  if (hex) { const h = hex[1].length === 3 ? hex[1].replace(/./g, (x) => x + x) : hex[1]; out = [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]; }
  else if (typeof document !== 'undefined') {
    cv = cv || document.createElement('canvas').getContext('2d');
    cv.fillStyle = '#010203'; cv.fillStyle = k; const v = cv.fillStyle;
    if (v !== '#010203' || k === '#010203') { const m = /^#([0-9a-f]{6})$/.exec(v); if (m) out = [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)]; else { const r = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(v); if (r) out = [+r[1], +r[2], +r[3]]; } }
  }
  cssCache.set(k, out); return out;
}
export function wallRoofColours(b, mode, hk) {
  if (mode === 'height') { const c = [70 + 90 * hk, 130 + 80 * hk, 170 + 70 * hk]; return { wall: c, roof: c }; }
  const s = b.spec, type = typeColour(b.tags.building === 'yes' ? b.tags.amenity || b.tags.shop || 'yes' : b.tags.building || b.tags['building:part']);
  if (mode === 'type') return { wall: type, roof: type.map((x) => x * 0.82) };
  const wall = cssRgb(s.colour) || MAT[s.material] || type;
  const roof = cssRgb(s.roofColour) || RMAT[s.roofMaterial] || (s.shape === 'flat' || s.shape === 'dome' ? wall.map((x) => x * 0.86) : [150, 92, 70]);
  return { wall, roof };
}
