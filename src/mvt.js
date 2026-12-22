// Minimal Mapbox Vector Tile (MVT v2) decoder — enough for OpenFreeMap / OpenMapTiles tiles:
// layers → features {id, type (1 point, 2 line, 3 polygon), props, geom: [[ [x,y], … ], …]} in tile units (0…extent).
// Spec: github.com/mapbox/vector-tile-spec (protobuf: Tile.layers = 3; Layer: name 1, features 2, keys 3, values 4, extent 5;
// Feature: id 1, tags 2, type 3, geometry 4; commands MoveTo 1, LineTo 2, ClosePath 7, zig-zag encoded params).

class Pbf {
  constructor(buf) { this.b = buf instanceof Uint8Array ? buf : new Uint8Array(buf); this.p = 0; this.len = this.b.length; }
  varint() {
    let v = 0, s = 0, byte;
    do { byte = this.b[this.p++]; if (s < 28) v |= (byte & 0x7f) << s; else v += (byte & 0x7f) * 2 ** s; s += 7; } while (byte >= 0x80 && this.p < this.len);
    return v >>> 0 === v ? v : v < 0 ? v + 4294967296 : v;
  }
  svarint() { const v = this.varint(); return v % 2 === 1 ? (v + 1) / -2 : v / 2; }
  bytes() { const n = this.varint(), s = this.p; this.p += n; return this.b.subarray(s, s + n); }
  string() { return new TextDecoder().decode(this.bytes()); }
  skip(wire) { if (wire === 0) this.varint(); else if (wire === 1) this.p += 8; else if (wire === 2) { const n = this.varint(); this.p += n; } else if (wire === 5) this.p += 4; else throw new Error('bad wire type ' + wire); }
  *fields(end = this.len) { while (this.p < end) { const k = this.varint(); yield [k >> 3, k & 7]; } }
}

function readValue(pb) {
  const end = pb.varint() + pb.p; let v = null;
  for (const [f, w] of pb.fields(end)) {
    if (f === 1) v = pb.string();
    else if (f === 2) { v = new DataView(pb.b.buffer, pb.b.byteOffset + pb.p, 4).getFloat32(0, true); pb.p += 4; }
    else if (f === 3) { v = new DataView(pb.b.buffer, pb.b.byteOffset + pb.p, 8).getFloat64(0, true); pb.p += 8; }
    else if (f === 4 || f === 5) v = pb.varint();
    else if (f === 6) v = pb.svarint();
    else if (f === 7) v = !!pb.varint();
    else pb.skip(w);
  }
  return v;
}

function readGeometry(cmds) {
  const rings = []; let x = 0, y = 0, cur = null, i = 0;
  while (i < cmds.length) {
    const c = cmds[i++], id = c & 7, n = c >> 3;
    if (id === 1 || id === 2) {
      for (let k = 0; k < n; k++) {
        const a = cmds[i++], b = cmds[i++]; x += (a >>> 1) ^ -(a & 1); y += (b >>> 1) ^ -(b & 1);
        if (id === 1) { cur = [[x, y]]; rings.push(cur); } else if (cur) cur.push([x, y]);
      }
    } else if (id === 7) { if (cur && cur.length) cur.push([cur[0][0], cur[0][1]]); }
    else break;
  }
  return rings;
}

// Decode the layers named in `want` (all layers if omitted).
export function decodeMvt(buf, want) {
  const pb = new Pbf(buf), out = {};
  for (const [f, w] of pb.fields()) {
    if (f !== 3 || w !== 2) { pb.skip(w); continue; }
    const end = pb.varint() + pb.p, L = { name: '', extent: 4096, keys: [], values: [], raw: [] };
    for (const [lf, lw] of pb.fields(end)) {
      if (lf === 1) L.name = pb.string();
      else if (lf === 2) L.raw.push(pb.bytes());
      else if (lf === 3) L.keys.push(pb.string());
      else if (lf === 4) L.values.push(readValue(pb));
      else if (lf === 5) L.extent = pb.varint();
      else pb.skip(lw);
    }
    pb.p = end;
    if (want && !want.includes(L.name)) continue;
    const feats = [];
    for (const raw of L.raw) {
      const fp = new Pbf(raw), ft = { id: null, type: 0, props: {}, geom: null }; let tags = [], cmds = [];
      for (const [ff, fw] of fp.fields()) {
        if (ff === 1) ft.id = fp.varint();
        else if (ff === 2) { const e = fp.varint() + fp.p; while (fp.p < e) tags.push(fp.varint()); }
        else if (ff === 3) ft.type = fp.varint();
        else if (ff === 4) { const e = fp.varint() + fp.p; while (fp.p < e) cmds.push(fp.varint()); }
        else fp.skip(fw);
      }
      for (let i = 0; i + 1 < tags.length; i += 2) ft.props[L.keys[tags[i]]] = L.values[tags[i + 1]];
      ft.geom = readGeometry(cmds);
      feats.push(ft);
    }
    out[L.name] = { extent: L.extent, features: feats };
  }
  return out;
}

// Signed area in tile units (MVT: exterior rings have positive area with y pointing down, holes negative).
export function ringArea(r) { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return a / 2; }

// tile unit → lon/lat
export function tileToLonLat(z, tx, ty, extent, px, py) {
  const n = 2 ** z, x = (tx + px / extent) / n, y = (ty + py / extent) / n;
  return [x * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI];
}
export function lonLatToTile(lon, lat, z) {
  const n = 2 ** z, r = lat * Math.PI / 180;
  return [(lon + 180) / 360 * n, (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n];
}

// OpenFreeMap: free vector tiles (OpenMapTiles schema), no key. The TileJSON names the current weekly build.
const OFM_TILEJSON = 'https://tiles.openfreemap.org/planet';
let tplP = null;
export async function ofmTemplate() {
  if (tplP) return tplP;
  tplP = (async () => {
    try { const c = JSON.parse(localStorage.getItem('zops-ofm') || 'null'); if (c && Date.now() - c.t < 86400e3 && c.tpl) return c.tpl; } catch (_) { /* ignore */ }
    const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 10000);
    try {
      const j = await (await fetch(OFM_TILEJSON, { signal: ctl.signal })).json();
      const tpl = j.tiles && j.tiles[0]; if (!tpl) throw new Error('no tile URL in TileJSON');
      try { localStorage.setItem('zops-ofm', JSON.stringify({ t: Date.now(), tpl })); } catch (_) { /* ignore */ }
      return tpl;
    } finally { clearTimeout(tm); }
  })();
  tplP.catch(() => { tplP = null; });
  return tplP;
}

const tileMem = new Map(); // raw tile bytes (decoded per request: the Location map wants "poi", City 3D "building")
export async function ofmTile(z, x, y, layers, timeout = 15000) {
  const k = `${z}/${x}/${y}`;
  let buf = tileMem.get(k);
  if (!buf) {
    const tpl = await ofmTemplate();
    const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), timeout);
    try {
      const r = await fetch(tpl.replace('{z}', z).replace('{x}', x).replace('{y}', y), { signal: ctl.signal, cache: 'force-cache' });
      if (r.status === 204 || r.status === 404) buf = new Uint8Array(0);
      else if (!r.ok) throw new Error(`HTTP ${r.status}`);
      else buf = new Uint8Array(await r.arrayBuffer());
    } finally { clearTimeout(tm); }
    tileMem.set(k, buf); if (tileMem.size > 24) tileMem.delete(tileMem.keys().next().value);
  }
  return buf.length ? decodeMvt(buf, layers) : {};
}
