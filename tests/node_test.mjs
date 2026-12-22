// Unit checks for the v3 modules (run: node tests/node_test.mjs)
globalThis.window = globalThis; globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const ok = [], bad = [];
const check = (name, cond, info = '') => (cond ? ok : bad).push(name + (info ? ' — ' + info : ''));
const root = new URL('../src/', import.meta.url).href;

// 1. Galilean moons vs Meeus Example 44.a (1992 Dec 16, 0h TD; X/Y in Jupiter radii)
const { galileanMoons } = await import(root + 'jupmoons.js');
const g = galileanMoons(new Date((2448972.50068 - 2440587.5) * 86400000));
const want = [[-3.44, 0.21], [7.44, 0.25], [1.24, 0.65], [7.08, 1.10]];
g.moons.forEach((m, i) => check(`Meeus 44.a ${m.name}`, Math.abs(m.X - want[i][0]) < 0.006 && Math.abs(m.Y - want[i][1]) < 0.006, `X ${m.X.toFixed(3)} Y ${m.Y.toFixed(3)}`));

// 2. Remote ID: build ASTM F3411 frames byte by byte, decode through the BLE service-data path
const RID = await import(root + 'remoteid.js');
const msg = () => new Uint8Array(25);
const le16 = (b, i, v) => { b[i] = v & 255; b[i + 1] = (v >> 8) & 255; };
const le32 = (b, i, v) => { const u = v >>> 0; b[i] = u & 255; b[i + 1] = (u >> 8) & 255; b[i + 2] = (u >> 16) & 255; b[i + 3] = (u >>> 24) & 255; };
const altEnc = (m) => Math.round((m + 1000) * 2);
const basic = msg(); basic[0] = 0x02; basic[1] = (1 << 4) | 2; [...'1581F5FJD239C00DW0B1'].forEach((c, i) => (basic[2 + i] = c.charCodeAt(0)));
const loc = msg(); loc[0] = 0x12; loc[1] = (2 << 4) | (1 << 2) | (1 << 1) | 0; loc[2] = 270 - 180; loc[3] = Math.round(12.5 / 0.25); loc[4] = (-3 / 0.5) & 255;
le32(loc, 5, Math.round(22.5726 * 1e7)); le32(loc, 9, Math.round(88.3639 * 1e7)); le16(loc, 13, altEnc(130)); le16(loc, 15, altEnc(128.5)); le16(loc, 17, altEnc(118)); loc[19] = 0x3b; le16(loc, 21, 1234);
const sys = msg(); sys[0] = 0x42; sys[1] = 1 | (1 << 2); le32(sys, 2, Math.round(22.5720 * 1e7)); le32(sys, 6, Math.round(88.3630 * 1e7)); le16(sys, 10, 1); sys[12] = 5; le16(sys, 18, altEnc(10)); le32(sys, 20, 300000000);
const self = msg(); self[0] = 0x32; self[1] = 0; [...'Survey flight'].forEach((c, i) => (self[2 + i] = c.charCodeAt(0)));
const op = msg(); op[0] = 0x52; op[1] = 0; [...'FIN87astrdge12k8'].forEach((c, i) => (op[2 + i] = c.charCodeAt(0)));
const pack = new Uint8Array(3 + 5 * 25); pack[0] = 0xf2; pack[1] = 25; pack[2] = 5; [basic, loc, sys, self, op].forEach((m, i) => pack.set(m, 3 + i * 25));
const svc = new Uint8Array(2 + pack.length); svc[0] = 0x0d; svc[1] = 7; svc.set(pack, 2);
const hex = [...svc].map((b) => b.toString(16).padStart(2, '0')).join('');
const e = RID.ingest('AA:BB:CC:DD:EE:01', -67, hex);
check('RID pack decoded', !!e && e.msgs === 5, e && `msgs ${e.msgs}`);
check('RID basic ID', e.uasId === '1581F5FJD239C00DW0B1' && /Serial/.test(e.idType) && /multirotor/.test(e.uaType), `${e.uasId} ${e.idType} ${e.uaType}`);
check('RID location', Math.abs(e.lat - 22.5726) < 1e-7 && Math.abs(e.lon - 88.3639) < 1e-7 && e.status === 'Airborne' && e.direction === 270 && e.speed === 12.5 && e.vspeed === -3, `${e.lat} ${e.lon} ${e.status} dir ${e.direction} v ${e.speed} vs ${e.vspeed}`);
check('RID altitudes', e.altPressure === 130 && e.altGeo === 128.5 && e.height === 118 && e.heightType === 'AGL', `${e.altPressure}/${e.altGeo}/${e.height} ${e.heightType}`);
check('RID system/operator/self-ID', Math.abs(e.opLat - 22.572) < 1e-7 && e.opLocType === 'Live GNSS' && e.description === 'Survey flight' && e.operatorId === 'FIN87astrdge12k8' && e.areaRadiusM === 50, `${e.opLat} ${e.opLocType} ${e.description} ${e.operatorId}`);
const { S } = await import(root + 'store.js');
check('RID entity in S.data.drones with sky angles', S.data.drones.length === 1 && Number.isFinite(S.data.drones[0].az) && Number.isFinite(S.data.drones[0].el));
check('RID rejects non-Remote-ID service data', RID.ingest('x', -50, '0c' + hex.slice(2)) === null);
const big = new Uint8Array(27); big[0] = 0x0d; big.set((() => { const m = msg(); m[0] = 0x12; m[3] = 255; m[4] = 126; return m; })(), 2);
const u = RID.decodeServiceData(big).messages[0];
check('RID unknown speed/vspeed/position', u.speed === null && u.vspeed === null && u.lat === null, JSON.stringify([u.speed, u.vspeed, u.lat]));

// 3. Meteor Watch streak finder + radiant test
const MW = await import(root + 'meteorwatch.js');
const W = 320, H = 180, rnd = (s => () => (s = (s * 16807) % 2147483647) / 2147483647)(42);
const noise = () => { const a = new Uint8Array(W * H); for (let i = 0; i < a.length; i++) a[i] = 10 + Math.floor(rnd() * 8); return a; };
const prev = noise(), cur = noise();
for (let t = 0; t <= 60; t++) { const x = Math.round(100 + t), y = Math.round(40 + t * 0.5); for (const dy of [0, 1]) cur[(y + dy) * W + x] = 220; }
const st = MW.findStreak(cur, prev, W, H);
check('streak found', st && st.ok && st.len > 55 && st.elong > 8, st && `len ${st.len.toFixed(1)} elong ${st.elong.toFixed(1)}`);
check('pure noise → nothing', !MW.findStreak(noise(), noise(), W, H)?.ok);
const blob = noise(); for (let y = 80; y < 86; y++) for (let x = 150; x < 156; x++) blob[y * W + x] = 230;
check('round blob (plane light / star) rejected', !MW.findStreak(blob, noise(), W, H)?.ok);
const bright = new Uint8Array(W * H).fill(200);
check('whole-frame change → camera moving', MW.findStreak(bright, noise(), W, H)?.moving === true);
const D = Math.PI / 180, en = (az, el) => [Math.sin(az * D) * Math.cos(el * D), Math.cos(az * D) * Math.cos(el * D), Math.sin(el * D)];
const shower = [{ code: 'TST', name: 'Test shower', az: 90, el: 60 }];
const along = MW.classifyPath(en(90, 45), en(90, 30), shower, true);
check('path away from radiant → member', along && along.code === 'TST' && along.off < 0.5);
check('path toward radiant → not a member', !MW.classifyPath(en(90, 30), en(90, 45), shower, true));
check('direction unknown → tests both ways', MW.classifyPath(en(90, 30), en(90, 45), shower, false)?.code === 'TST');
check('perpendicular path far from radiant → sporadic', !MW.classifyPath(en(200, 20), en(220, 20), shower, false));

// 4. CITY 3D helpers
const CV = await import(root + 'cityview.js');
check('height tag in metres', CV.buildingHeight({ building: 'yes', height: '42 m' }).h === 42);
check('height tag in feet', Math.abs(CV.buildingHeight({ building: 'yes', height: '100 ft' }).h - 30.48) < 1e-9);
check('levels → height', Math.abs(CV.buildingHeight({ building: 'yes', 'building:levels': '10' }).h - 32) < 1e-9);
check('no tags → estimate flagged', CV.buildingHeight({ building: 'house' }).est === true);
const q = CV.overpassQuery(22.5726, 88.3639, 700);
check('Overpass query (buildings + building parts + roads)', /^\[out:json\]/.test(q) && q.includes('way["building"](around:700,22.572600,88.363900)') && q.includes('way["building:part"](around:700') && q.endsWith('out geom qt;'));
const tf = CV.tilesFor(22.5726, 88.3639, 500);
check('City 3D: z14 tiles covering 500 m around Kolkata', tf.length >= 1 && tf.length <= 4 && tf.some(([x, y]) => x === 12213 && y === 7137), JSON.stringify(tf));

// 5. v5: stellar events, OpenSky parsing, aircraft silhouettes, weather sampling, event severity
const ST = await import(root + 'stellar.js');
const pd = ST.parseDesignation('PNV J19450648+1822422');
check('CBAT designation → RA/Dec', pd && Math.abs(pd.ra - 296.277) < 1e-3 && Math.abs(pd.dec - 18.378389) < 1e-5, pd && `${pd.ra.toFixed(4)} ${pd.dec.toFixed(5)}`);
const pdS = ST.parseDesignation('TCP J05304412-6912080');
check('southern designation sign', pdS && pdS.dec < -69.2 && pdS.dec > -69.21, pdS && pdS.dec.toFixed(4));
// Moon phases Dec 2026, UTC, from moongiant.com/moonphases/december/2026 (checked 2026-11-25): LQ Dec 1 06:08, NM Dec 9 00:51, FQ Dec 17 05:42, FM Dec 24 01:28
const ev = ST.computeSkyEvents(new Date('2026-11-25T00:00:00Z'));
const ph = (name) => ev.find((x) => x.title === name);
const pub = { 'Last quarter': '2026-12-01T06:08Z', 'New Moon': '2026-12-09T00:51Z', 'First quarter': '2026-12-17T05:42Z', 'Full Moon': '2026-12-24T01:28Z' };
for (const [n, t] of Object.entries(pub)) { const x = ph(n), dm = x ? Math.abs(x.t - Date.parse(t)) / 60e3 : 1e9; check(`${n} within 15 min of published`, dm <= 15, `${dm.toFixed(1)} min off`); }
const mj = ev.find((x) => /Moon .* from Jupiter/.test(x.title));
check('Moon–Jupiter close approach 30 Nov 2026 (Star Walk lists an occultation that day)', mj && new Date(mj.t).toISOString().startsWith('2026-11-30') && mj.sepDeg < 2, mj && mj.title);
const FD = await import(root + 'feeds.js');
const os = FD.parseOpenSky({ time: 1764000000, states: [
  ['abc123', 'AIC101  ', 'India', 1763999990, 1763999995, 77.1, 28.6, 10668, false, 250, 90, 0, null, 10700, '1234', false, 0, 6],
  ['def456', '', 'India', null, 1763999900, 72.8, 19.1, null, true, 0, 0, 0, null, null, null, false, 0, 0],
  ['0a0b0c', 'HELI1', 'India', 1763999999, 1763999999, 88.3, 22.5, 300, false, 50, 10, 2, null, 310, null, false, 0, 8]] });
check('OpenSky states → aircraft (ground dropped)', os.length === 2 && os[0].id === 'abc123' && os[0].name === 'AIC101' && Math.abs(os[0].altFt - 35000) < 1 && Math.abs(os[0].gsKt - 485.96) < 0.1 && os[0].snap === true, JSON.stringify(os.map((a) => [a.id, a.name, Math.round(a.altFt), Math.round(a.gsKt)])));
check('OpenSky category 8 → rotorcraft A7, category 6 → heavy A5', os[1].category === 'A7' && os[0].category === 'A5', os.map((a) => a.category).join(','));
const PL = await import(root + 'planes.js');
check('silhouettes by category/type', PL.planeKind({ category: 'A7' }) === 'heli' && PL.planeKind({ category: 'A5' }) === 'heavy' && PL.planeKind({ type: 'B77W' }) === 'heavy' && PL.planeKind({ type: 'C172' }) === 'prop' && PL.planeKind({ military: true, type: 'F16' }) === 'fighter' && PL.planeKind({ type: 'A320' }) === 'jet');
const WX = await import(root + 'wx.js');
const N = 4, mk = (f) => { const a = new Float32Array(N); for (let k = 0; k < N; k++) a[k] = f(k); return a; };
S.wx.grid = { nx: 2, ny: 2, lats: [0, 10], lons: [0, 10], w: 0, e: 10, s: 0, n: 10, times: [Date.now() - 1000], p: mk((k) => [1000, 1010, 1020, 1030][k]), u: mk(() => 0), v: mk(() => 0), ws: mk(() => 0), wg: mk(() => 0), c: mk(() => 0), r: mk(() => 0), t: mk(() => 0) };
check('bilinear weather sample', Math.abs(WX.sample('p', 5, 5, 0) - 1015) < 1e-3 && Math.abs(WX.sample('p', 0, 10, 0) - 1010) < 1e-3 && Number.isNaN(WX.sample('p', 20, 5, 0)), `${WX.sample('p', 5, 5, 0)}`);
const EV = await import(root + 'events.js');
check('news severity keywords', EV.newsSeverity('Conflict', 'Airstrike kills dozens in city') === 5 && EV.newsSeverity('Accident', 'Minor derailment, no injuries') === 2 && EV.newsSeverity('Disaster', 'Flood warning issued') === 3);

const NET = await import(root + 'net.js');
const locU = ['http://127.0.0.1:11434', 'http://localhost:11434', 'http://192.168.1.20:8000', 'http://10.0.0.5', 'http://172.20.1.1', 'http://100.101.102.103:8080', 'http://desktop:5000', 'http://desktop.tail1234.ts.net', 'http://pi.local', 'http://[fd7a:115c:a1e0::1]:11434'];
const pubU = ['http://8.8.8.8', 'https://api.openai.com/v1', 'http://example.com', 'http://172.32.0.1', 'http://100.128.0.1', 'http://evil.ts.net.example.com', 'notaurl'];
check('local-AI address guard: home network / Tailscale yes, internet no', locU.every(NET.isLocalAiHost) && !pubU.some(NET.isLocalAiHost), [...locU.filter((u) => !NET.isLocalAiHost(u)), ...pubU.filter(NET.isLocalAiHost)].join(' '));
const AI = (await import(root + 'assistant.js'))._test;
const acts = (t) => JSON.stringify(AI.rules(t)?.actions || null);
const cases = [['show wind', [{ do: 'weather', mode: 'wind' }]], ['Go to Tokyo', [{ do: 'goto', place: 'tokyo' }]], ['fly to new york city please', [{ do: 'goto', place: 'new york city' }]], ['open events', [{ do: 'panel', name: 'events' }]],
  ['show me the globe', [{ do: 'view', view: 'globe' }]], ['fisheye', [{ do: 'armode', mode: 'fisheye' }]], ['360 view', [{ do: 'armode', mode: 'pano' }]], ['turn off the rain', [{ do: 'weather', mode: 'off' }]], ['god mode', [{ do: 'view', view: 'god' }]],
  ['where is ISS', [{ do: 'find', query: 'iss' }]], ['check live data', [{ do: 'check' }]], ['show planes', [{ do: 'layer', name: 'aircraft', on: true }, { do: 'view', view: 'flat' }]], ['pressure', [{ do: 'weather', mode: 'pressure' }]], ["what's overhead?", null], ['why is the sky blue', null]];
const badRules = cases.filter(([t, w]) => acts(t) !== JSON.stringify(w));
check('navigator commands parsed (15 phrasings)', !badRules.length, badRules.map(([t]) => `${t} → ${acts(t)}`).join('; '));
const pa = AI.parseActions('Sure, heading there.\nACTION {"do":"goto","place":"Paris"}\n```\nACTION: {"do":"weather","mode":"rain"}\n```\nACTION {broken');
check('ACTION lines pulled out of an AI reply (plain, code-fenced; broken JSON ignored)', pa.actions.length === 2 && pa.actions[0].place === 'Paris' && pa.actions[1].mode === 'rain' && !/ACTION \{"do/.test(pa.text) && pa.text.startsWith('Sure'), JSON.stringify(pa));
check('model choice: saved model, else a Qwen, else the first', AI.pickModel(['llama3', 'qwen2.5:1.5b'], '') === 'qwen2.5:1.5b' && AI.pickModel(['llama3', 'qwen2.5:1.5b'], 'llama3') === 'llama3' && AI.pickModel(['phi3'], 'gone') === 'phi3');

check('storm names: GDACS "Tropical Cyclone AKVAN-26" ↔ EONET "Tropical Cyclone Akvan" match; display "Tropical Cyclone Akvan"', FD.stormBaseName('Tropical Cyclone AKVAN-26') === 'akvan' && FD.stormBaseName('Severe Cyclonic Storm Akvan') === 'akvan' && FD.prettyStormName('Tropical Cyclone AKVAN-26') === 'Tropical Cyclone Akvan' && FD.prettyStormName('Typhoon FUNG-WONG-25') === 'Typhoon Fung-Wong');
const gu = new URL(FD.URLS.gdacs(30));
check('GDACS query: cyclones only, 30 days, all alert levels', gu.searchParams.get('eventlist') === 'TC' && gu.searchParams.get('alertlevel') === 'green;orange;red' && Math.floor((Date.now() - Date.parse(gu.searchParams.get('fromdate'))) / 864e5) === 30, gu.search);

// 5.3: vector-tile decoder, parametric buildings, link parsing, Location-map projection
const MV = await import(root + 'mvt.js');
{ // hand-built MVT: layer "building", extent 4096, one square feature with render_height=26 (double)
  const vi = (n) => { const o = []; while (n > 127) { o.push((n & 127) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
  const key = (f, w) => vi(f * 8 + w), zz = (n) => (n << 1) ^ (n >> 31), ld = (f, bytes) => [...key(f, 2), ...vi(bytes.length), ...bytes];
  const str = (t) => [...new TextEncoder().encode(t)], dbl = (x) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, x, true); return [...b]; };
  const geom = [9, zz(100), zz(100), 26, zz(200), zz(0), zz(0), zz(200), zz(-200), zz(0), 15]; // M 100,100 L 300,100 300,300 100,300 Z
  const feat = [...key(1, 0), ...vi(42), ...ld(2, [0, 0]), ...key(3, 0), 3, ...ld(4, geom.flatMap(vi))];
  const layer = [...key(15, 0), 2, ...ld(1, str('building')), ...ld(2, feat), ...ld(3, str('render_height')), ...ld(4, [...key(3, 1), ...dbl(26)]), ...key(5, 0), ...vi(4096)];
  const T = MV.decodeMvt(new Uint8Array(ld(3, layer))), f = T.building?.features[0];
  check('MVT decode: layer, id, tags, polygon ring', f && f.id === 42 && f.type === 3 && f.props.render_height === 26 && T.building.extent === 4096 && JSON.stringify(f.geom[0]) === '[[100,100],[300,100],[300,300],[100,300],[100,100]]', JSON.stringify(f));
  check('MVT ring orientation: exterior has positive area (spec 4.3.4.4)', MV.ringArea(f.geom[0]) > 0);
}
const [tx, ty] = MV.lonLatToTile(88.3639, 22.5726, 14), back = MV.tileToLonLat(14, Math.floor(tx), Math.floor(ty), 4096, (tx % 1) * 4096, (ty % 1) * 4096);
check('tile ↔ lon/lat round trip', Math.abs(back[0] - 88.3639) < 1e-9 && Math.abs(back[1] - 22.5726) < 1e-9 && Math.floor(tx) === 12213 && Math.floor(ty) === 7137);
const B3 = await import(root + 'buildings3d.js');
{
  const sq = [[0, 0], [20, 0], [20, 10], [0, 10]], sp = B3.buildingSpec({ building: 'house', 'building:levels': '2', 'roof:shape': 'gabled', 'roof:height': '3' }, sq);
  const m = B3.buildMesh(sq, sp), ridge = m.roof.flatMap((f) => f.v).filter((v) => Math.abs(v[2] - m.peak) < 1e-9);
  check('parametric: gabled roof ridge runs along the long side at the peak', Math.abs(sp.wallTop - 6.4) < 1e-9 && Math.abs(sp.total - 9.4) < 1e-9 && ridge.length && ridge.every((v) => Math.abs(v[1] - 5) < 1e-9), JSON.stringify({ top: sp.wallTop, total: sp.total }));
  check('parametric: walls face outwards, roofs face up', m.walls.filter((f) => f.wall).every((f) => Math.abs(f.n[2]) < 1e-9) && m.roof.every((f) => f.n[2] > 0));
  const ob = B3.obb([[0, 0], [10, 10], [5, 15], [-5, 5]]);
  check('oriented box of a rotated rectangle', Math.abs(ob.L - Math.hypot(10, 10)) < 1e-9 && Math.abs(ob.W - Math.hypot(5, 5)) < 1e-9);
  const flat = B3.buildingSpec({ building: 'yes' }, sq);
  check('untagged height is marked ESTIMATED', flat.est.includes('height'));
}
const LV = await import(root + 'live.js');
const pl = (u) => LV.parseLink(u), kinds = [
  ['https://www.youtube.com/watch?v=LuKwFajn37U', 'yt', 'LuKwFajn37U'], ['https://youtu.be/LuKwFajn37U?si=x', 'yt', 'LuKwFajn37U'], ['youtube.com/live/LuKwFajn37U', 'yt', 'LuKwFajn37U'], ['https://www.youtube.com/shorts/LuKwFajn37U', 'yt', 'LuKwFajn37U'],
  ['https://www.youtube-nocookie.com/embed/LuKwFajn37U?autoplay=1', 'yt', 'LuKwFajn37U'], ['https://www.youtube.com/channel/UCknLrEdhRCp1aegoMqRaCZg/live', 'ytch', 'UCknLrEdhRCp1aegoMqRaCZg'],
  ['https://www.youtube.com/embed/live_stream?channel=UCknLrEdhRCp1aegoMqRaCZg', 'ytch', 'UCknLrEdhRCp1aegoMqRaCZg'], ['https://www.youtube.com/@NDTV/live', 'ythandle', '@NDTV'],
  ['https://cdn-004.whatsupcams.com/hls/hr_dubrovnik07.m3u8', 'hls'], ['https://worldcams.tv/player?url=https://x.example/a/stream.m3u8', 'hls'], ['http://192.168.1.9/axis-cgi/mjpg/video.cgi', 'mjpeg'],
  ['https://example.com/cam/latest.jpg', 'img'], ['https://example.com/clip.mp4', 'video'], ['https://v.angelcam.com/iframe?v=v8ypjkxzy6', 'page']];
const badK = kinds.filter(([u, k, id]) => { const r = pl(u); return r.kind !== k || (id && (r.id || r.ch || r.handle) !== id); });
check('live links: YouTube (watch, youtu.be, live, shorts, embed, channel, @handle), HLS, MJPEG, image, video, page', !badK.length, badK.map(([u]) => u + ' → ' + JSON.stringify(pl(u))).join('; '));
const refused = ['javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'https://user:pw@cam.example.com/x.jpg', 'http://www.insecam.org/en/view/1/', 'https://www.youtube.com/'];
check('live links: unsafe or useless ones refused', refused.every((u) => pl(u).kind === 'bad'), refused.filter((u) => pl(u).kind !== 'bad').join(' '));
check('worldcams player wrapper unwrapped', LV.feedSource({ videoUrl: 'https://worldcams.tv/player?url=https://s.example/live/x.m3u8' }).url === 'https://s.example/live/x.m3u8');
check('curated YouTube cam keeps its channel for fallback', LV.feedSource({ videoUrl: 'https://www.youtube.com/embed/rulGLEdCHZU?autoplay=1', ytChannel: 'UCsvVB0izExckoxLqPIYla6Q' }).ch === 'UCsvVB0izExckoxLqPIYla6Q');
check('news channels all have channel IDs', LV.NEWS_CHANNELS.length >= 15 && LV.NEWS_CHANNELS.every((c) => /^UC[\w-]{22}$/.test(c.ch)));
const WC = (await import(root + 'ge/constants/worldcamsFeeds.js')).WORLDCAMS_FEEDS;
check('bundled webcams: only re-checked ones (22 Dec 2026), each playable', WC.length === 333 && WC.every((f) => f.checked === '2026-12-22' && LV.feedSource(f).kind !== 'bad'), `${WC.length}`);
const BM = await import(root + 'basemap.js');
check('base maps: no key anywhere, tile maths', Object.values(BM.BASEMAPS).every((b) => !b.tile || !/key=|apikey|token/i.test(b.tile(5, 1, 2))) && Math.abs(BM.tileLon(12213, 14) - 88.35205078125) < 1e-9 && Math.abs(BM.tileLat(7137, 14) - 22.57344) < 1e-5 && BM.zoomFor(2 * Math.PI * 1e6, 19) === 15 && BM.zoomFor(10, 19) === 1);
{ // a Mercator tile drawn through the identity projection lands exactly on its pixel square
  const calls = []; const ctx = { save() {}, restore() {}, setTransform: (...m) => calls.push(['T', ...m]), drawImage: (...a) => calls.push(['D', ...a]), set globalAlpha(v) {}, set imageSmoothingEnabled(v) {} };
  globalThis.Image = class { constructor() { this.naturalWidth = 256; setTimeout(() => { this.onload && this.onload(); }, 0); } set src(v) { this._s = v; } };
  globalThis.window = globalThis.window || {}; if (typeof window.dispatchEvent !== 'function') window.dispatchEvent = () => {}; globalThis.Event = globalThis.Event || class {};
  const z = 3, proj = (lon, lat) => { const x = (lon + 180) / 360 * 2048, s = Math.sin(lat * Math.PI / 180), y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 2048; return [x, y]; };
  const opts = { z, bounds: { s: -10, n: 10, w: -10, e: 10 }, tileFn: (zz, x, y) => `t/${zz}/${x}/${y}`, n: 1 };
  BM.drawTileMesh(ctx, proj, opts); await new Promise((r) => setTimeout(r, 5)); calls.length = 0; BM.drawTileMesh(ctx, proj, opts);
  const t = calls.find((c) => c[0] === 'T');
  check('tile mesh: Mercator tile 3/3/3 maps to pixels 768–1024 (scale 1)', calls.filter((c) => c[0] === 'D').length === 4 && t && Math.abs(t[1] - 1) < 1e-9 && Math.abs(t[4] - 1) < 1e-9 && Math.abs(t[5] - 768) < 1e-6 && Math.abs(t[6] - 768) < 1e-6, JSON.stringify(t));
}
const PLC = await import(root + 'places.js');
check('nearby categories map to OpenMapTiles POI classes', PLC.NEAR.length === 9 && PLC.NEAR.find((n) => n.id === 'hospital').cls.includes('hospital') && PLC.NEAR.find((n) => n.id === 'hotel').cls.includes('lodging'));

console.log(ok.map((x) => 'PASS ' + x).join('\n'));
if (bad.length) { console.log(bad.map((x) => 'FAIL ' + x).join('\n')); process.exit(1); }
console.log(`\n${ok.length}/${ok.length} unit checks passed`);
