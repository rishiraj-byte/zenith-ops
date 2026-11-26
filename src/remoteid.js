// Drone Remote ID (ASTM F3411 / ASD-STAN prEN 4709-002) over Bluetooth LE — Zenith AR feature.
// Android scans BLE service data UUID 0xFFFA and hands the raw bytes here: window.__zRid(addr, rssi, hex).
// Layout per the Open Drone ID reference (opendroneid-core-c); lat/lon and vertical speed are SIGNED.
import { S, emit, setStatus } from './store.js';
import { lookAngles } from './util.js';

export const UA_TYPES = ['None', 'Aeroplane', 'Helicopter / multirotor', 'Gyroplane', 'Hybrid lift (VTOL)', 'Ornithopter', 'Glider', 'Kite', 'Free balloon', 'Captive balloon', 'Airship', 'Free fall / parachute', 'Rocket', 'Tethered powered aircraft', 'Ground obstacle', 'Other'];
export const ID_TYPES = ['None', 'Serial number (ANSI/CTA-2063-A)', 'CAA registration ID', 'UTM assigned UUID', 'Specific session ID'];
export const STATUS = ['Undeclared', 'Ground', 'Airborne', 'Emergency', 'Remote ID system failure'];
const OP_LOC = ['Take-off point', 'Live GNSS', 'Fixed location'];

const u16 = (b, i) => b[i] | (b[i + 1] << 8);
const i32 = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24); // signed via JS bitwise
const u32 = (b, i) => i32(b, i) >>> 0;
const alt = (v) => (v === 0 ? null : v / 2 - 1000); // 0 = invalid/unknown (-1000 m)
const ascii = (b, i, n) => String.fromCharCode(...b.slice(i, i + n)).replace(/\0.*$/s, '').trim();

export function hexToBytes(hex) {
  const out = new Uint8Array(hex.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

// One 25-byte message (or a message pack). Returns an array of decoded messages.
export function decodeMessage(m) {
  if (!m || m.length < 25) return [];
  const type = m[0] >> 4, version = m[0] & 0x0f;
  switch (type) {
    case 0x0: return [{ type: 'basic', version, idType: m[1] >> 4, uaType: m[1] & 0x0f, uasId: ascii(m, 2, 20) }];
    case 0x1: {
      const st = m[1], speedMult = st & 1, ew = (st >> 1) & 1;
      let dir = m[2] + (ew ? 180 : 0);
      const sp = m[3] === 255 ? null : speedMult ? m[3] * 0.75 + 255 * 0.25 : m[3] * 0.25;
      const vs = m[4] === 126 ? null : ((m[4] << 24) >> 24) * 0.5; // int8 · 0.5 m/s; 126 (= 63 m/s) means unknown
      const lat = i32(m, 5) / 1e7, lon = i32(m, 9) / 1e7;
      const ts = u16(m, 21);
      return [{
        type: 'location', version, status: st >> 4, heightType: (st >> 2) & 1 ? 'AGL' : 'above take-off',
        direction: dir > 360 ? null : dir, speed: sp, vspeed: vs,
        lat: lat === 0 && lon === 0 ? null : lat, lon: lat === 0 && lon === 0 ? null : lon,
        altPressure: alt(u16(m, 13)), altGeo: alt(u16(m, 15)), height: alt(u16(m, 17)),
        hAcc: m[19] & 0x0f, vAcc: m[19] >> 4, baroAcc: m[20] >> 4, speedAcc: m[20] & 0x0f,
        tenthsSinceHour: ts === 0xffff ? null : ts,
      }];
    }
    case 0x2: return [{ type: 'auth', version, authType: m[1] >> 4, page: m[1] & 0x0f }];
    case 0x3: return [{ type: 'selfid', version, descType: m[1], text: ascii(m, 2, 23) }];
    case 0x4: {
      const f = m[1], la = i32(m, 2) / 1e7, lo = i32(m, 6) / 1e7;
      return [{
        type: 'system', version, opLocType: OP_LOC[f & 3] || 'Unknown', classType: (f >> 2) & 7,
        opLat: la === 0 && lo === 0 ? null : la, opLon: la === 0 && lo === 0 ? null : lo,
        areaCount: u16(m, 10), areaRadiusM: m[12] * 10, areaCeiling: alt(u16(m, 13)), areaFloor: alt(u16(m, 15)),
        euCategory: m[17] >> 4, euClass: m[17] & 0x0f, opAltGeo: alt(u16(m, 18)),
        time: u32(m, 20) ? new Date((u32(m, 20) + 1546300800) * 1000) : null, // seconds since 2019-01-01 00:00 UTC
      }];
    }
    case 0x5: return [{ type: 'operator', version, opIdType: m[1], operatorId: ascii(m, 2, 20) }];
    case 0xf: {
      const size = m[1], n = Math.min(m[2], 9), out = [];
      if (size !== 25) return [];
      for (let i = 0; i < n; i++) out.push(...decodeMessage(m.slice(3 + i * 25, 3 + (i + 1) * 25)));
      return out;
    }
    default: return [];
  }
}

// BLE service data for UUID 0xFFFA: [app code 0x0D][message counter][message or pack]
export function decodeServiceData(bytes) {
  if (!bytes || bytes.length < 27 || bytes[0] !== 0x0d) return null;
  return { counter: bytes[1], messages: decodeMessage(bytes.slice(2)) };
}

const drones = new Map();
export function ingest(addr, rssi, hex, now = Date.now()) {
  const d = decodeServiceData(hexToBytes(hex));
  if (!d || !d.messages.length) return null;
  let e = drones.get(addr);
  if (!e) { e = { kind: 'drone', id: addr, addr, name: 'Drone ' + addr.slice(-5), first: now, msgs: 0 }; drones.set(addr, e); }
  e.rssi = rssi; e.last = now; e.counter = d.counter; e.msgs += d.messages.length;
  for (const m of d.messages) {
    if (m.type === 'basic' && m.uasId) { e.uasId = m.uasId; e.idType = ID_TYPES[m.idType] || 'Other'; e.uaType = UA_TYPES[m.uaType] || 'Other'; e.name = m.uasId; }
    if (m.type === 'location' && m.lat !== null) Object.assign(e, { lat: m.lat, lon: m.lon, status: STATUS[m.status] || 'Reserved', heightType: m.heightType, direction: m.direction, speed: m.speed, vspeed: m.vspeed, altGeo: m.altGeo, altPressure: m.altPressure, height: m.height, posT: now });
    if (m.type === 'selfid' && m.text) e.description = m.text;
    if (m.type === 'system') Object.assign(e, { opLat: m.opLat, opLon: m.opLon, opLocType: m.opLocType, opAltGeo: m.opAltGeo, areaRadiusM: m.areaRadiusM, sysTime: m.time });
    if (m.type === 'operator' && m.operatorId) e.operatorId = m.operatorId;
  }
  update(now);
  return e;
}

export function update(now = Date.now()) {
  for (const [k, e] of drones) if (now - e.last > 90000) drones.delete(k);
  const obs = S.observer;
  S.data.drones = [...drones.values()].filter((e) => Number.isFinite(e.lat));
  for (const e of S.data.drones) {
    const altM = e.altGeo ?? e.altPressure ?? ((e.height ?? 0) + (e.opAltGeo ?? obs.alt ?? 0));
    e.altKm = altM / 1000;
    const la = lookAngles(obs, e.lat, e.lon, e.altKm);
    e.az = la.az; e.el = la.el; e.range = la.range;
  }
  setStatus('drones', S.data.drones.length ? 'ok' : (S.status.drones?.state === 'error' ? 'error' : 'ok'), { n: S.data.drones.length, src: 'BLE Remote ID' });
  emit('data', 'drones');
}

export function installBridge() {
  S.data.drones = S.data.drones || [];
  window.__zRid = (addr, rssi, hex) => { try { ingest(String(addr), Number(rssi), String(hex)); } catch (e) { console.warn('rid', e); } };
  window.__zRidStatus = (s) => setStatus('drones', /^scanning/.test(s) ? 'ok' : 'error', { msg: s, n: S.data.drones.length });
  setInterval(() => update(), 5000);
}
export const hasBle = () => !!(window.ZNative && typeof window.ZNative.startRemoteId === 'function');
export function setScanning(on) {
  if (!hasBle()) { setStatus('drones', 'error', { msg: 'Drone Remote ID needs the Android app (Bluetooth LE)' }); return false; }
  try { on ? window.ZNative.startRemoteId() : window.ZNative.stopRemoteId(); return true; } catch (e) { setStatus('drones', 'error', { msg: e.message }); return false; }
}
