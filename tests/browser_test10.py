"""v5.3 tests: Location map (tiles, search, tap → address, nearby places, Google), City 3D (vector tiles first, Overpass
detail later, parametric buildings, tap a building), live video (camera player survives the card's 1-s refresh, YouTube
links turned into embeds, news by channel, your own links with the safety rules, PC media proxy token), god-mode flicker,
phone layout. Every outside service is mocked; the real services were checked separately from the owner's PC."""
import json, os, socket, struct, subprocess, sys, time, zlib, math, urllib.request, urllib.error
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp/zops_shots10'; os.makedirs(OUT, exist_ok=True)
src2 = open(os.path.join(HERE, 'browser_test2.py')).read()
exec(src2[src2.index('def body(path)'):src2.index('with sync_playwright()')].replace('PORT', 'PORT10'), globals())
M1 = os.path.join(HERE, 'mocks'); M2 = os.path.join(HERE, 'mocks2'); PORT10 = 8810
results, errors = [], []
def check(n, c, d=''): results.append((n, bool(c))); print(('PASS ' if c else 'FAIL ') + n + (f'  [{d}]' if d else ''))
srv = subprocess.Popen([sys.executable, '-I', os.path.join(HERE, '..', 'pc', 'zenith_ops.py'), '--no-browser', '--port', str(PORT10)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
import atexit; atexit.register(srv.terminate)
for _ in range(50):
    try: socket.create_connection(('127.0.0.1', PORT10), 0.2).close(); break
    except OSError: time.sleep(0.1)

# ── test data: one z14 vector tile (buildings, roads, POIs) centred on the observer ──
Z, TX, TY = 14, 12213, 7137
LON = (TX + 0.5) / 2 ** Z * 360 - 180; LAT = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (TY + 0.5) / 2 ** Z))))
def vi(n):
    o = bytearray()
    while n > 127: o.append((n & 127) | 128); n >>= 7
    o.append(n); return bytes(o)
key = lambda f, w: vi(f * 8 + w); zz = lambda n: (n << 1) ^ (n >> 31); ld = lambda f, b: key(f, 2) + vi(len(b)) + b
def layer(name, feats, keys, vals):
    out = key(15, 0) + vi(2) + ld(1, name.encode())
    for f in feats: out += ld(2, f)
    for k in keys: out += ld(3, k.encode())
    for v in vals: out += ld(4, key(1, 2) + vi(len(v.encode())) + v.encode() if isinstance(v, str) else key(3, 1) + struct.pack('<d', v))
    return ld(3, out + key(5, 0) + vi(4096))
def feat(fid, tags, typ, cmds): return key(1, 0) + vi(fid) + ld(2, b''.join(vi(t) for t in tags)) + key(3, 0) + vi(typ) + ld(4, b''.join(vi(c) for c in cmds))
cur = [0, 0]
def square(x, y, s):  # exterior ring, positive area in tile coords (y down): MoveTo (relative to the cursor), 3×LineTo, ClosePath
    out = [9, zz(x - cur[0]), zz(y - cur[1]), 26, zz(s), zz(0), zz(0), zz(s), zz(-s), zz(0), 15]
    cur[0], cur[1] = x, y + s; return out
# 64 buildings in an 8×8 grid around the tile centre (each 30×30 units ≈ 16 m, 80 units apart ≈ 43 m): heights 5 (= untagged) / 26 / 48
bfeats = []
for i, h in enumerate([5.0, 26.0, 48.0]):
    cmds = []; cur[0] = cur[1] = 0
    for gx in range(8):
        for gy in range(8):
            if (gx + gy) % 3 != i: continue
            cmds += square(2048 - 320 + gx * 80, 2048 - 320 + gy * 80, 30)
    bfeats.append(feat(i + 1, [0, i], 3, cmds))
buildings = layer('building', bfeats, ['render_height'], [5.0, 26.0, 48.0])
roads = layer('transportation', [feat(10, [0, 0], 2, [9, zz(1000), zz(2048), 10, zz(2096), zz(0)])], ['class'], ['primary'])
pts = [(2048 + 60, 2048 + 20, 0, 0), (2048 - 200, 2048 + 150, 0, 1), (2048 + 400, 2048 - 90, 1, 2)]  # hospital ×2, pharmacy
pfeats = [feat(20 + k, [0, c, 1, c, 2, 2 + n], 1, [9, zz(x), zz(y)]) for k, (x, y, c, n) in enumerate(pts)]
poi = layer('poi', pfeats, ['class', 'subclass', 'name'], ['hospital', 'pharmacy', 'Test General Hospital', 'Second Clinic', 'Night Pharmacy'])
MVT = buildings + roads + poi
OSM = {'elements': [
    {'type': 'way', 'id': 9001, 'tags': {'building': 'church', 'roof:shape': 'gabled', 'roof:height': '6', 'building:levels': '3', 'name': 'Test Church'}, 'geometry': [{'lat': LAT, 'lon': LON}, {'lat': LAT, 'lon': LON + 0.0003}, {'lat': LAT + 0.00015, 'lon': LON + 0.0003}, {'lat': LAT + 0.00015, 'lon': LON}, {'lat': LAT, 'lon': LON}]},
    {'type': 'way', 'id': 9002, 'tags': {'building': 'yes', 'height': '60', 'roof:shape': 'dome'}, 'geometry': [{'lat': LAT + 0.001, 'lon': LON}, {'lat': LAT + 0.001, 'lon': LON + 0.0004}, {'lat': LAT + 0.0014, 'lon': LON + 0.0004}, {'lat': LAT + 0.0014, 'lon': LON}, {'lat': LAT + 0.001, 'lon': LON}]},
    {'type': 'way', 'id': 9003, 'tags': {'highway': 'primary', 'name': 'Test Road'}, 'geometry': [{'lat': LAT - 0.001, 'lon': LON - 0.002}, {'lat': LAT - 0.001, 'lon': LON + 0.002}]}]}
def png(r, g, b):
    raw = b''.join(b'\x00' + bytes([r, g, b]) * 256 for _ in range(256))
    ch = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + ch(b'IHDR', struct.pack('>IIBBBBB', 256, 256, 8, 2, 0, 0, 0)) + ch(b'IDAT', zlib.compress(raw)) + ch(b'IEND', b'')
TILE_PNG = png(14, 22, 34)
held = []
def release():
    while held: held.pop().fulfill(status=200, body=json.dumps(OSM), headers={'content-type': 'application/json', 'access-control-allow-origin': '*'})
counts = {'esri': 0, 'tile': 0, 'ofm': 0, 'overpass': 0, 'nom_s': 0, 'nom_r': 0, 'gmap': 0, 'yt_embed': 0, 'yt_api': 0}
YT_API = """window.YT = { Player: function (el, o) { el.__ytp = (el.__ytp || 0) + 1; window.__ytPlayers = (window.__ytPlayers || 0) + 1; this.destroy = function () {}; var dead = /DEADVID0000/.test(el.src); setTimeout(function () { if (dead) o.events.onError({ data: 150 }); else o && o.events && o.events.onStateChange && o.events.onStateChange({ data: 1 }); }, 200); } }; setTimeout(function () { window.onYouTubeIframeAPIReady && window.onYouTubeIframeAPIReady(); }, 50);"""

def routes(pg):
    mock(pg)
    def cnt(k, status, body, ctype, delay=0):
        def h(route):
            counts[k] += 1
            if delay: time.sleep(delay)
            route.fulfill(status=status, body=body, headers={'content-type': ctype, 'access-control-allow-origin': '*'})
        return h
    def esri(route):
        k = 'esri' if 'World_Imagery' in route.request.url else 'tile'; counts[k] += 1
        route.fulfill(status=200, body=TILE_PNG, headers={'content-type': 'image/png', 'access-control-allow-origin': '*'})
    pg.route('https://server.arcgisonline.com/**', esri)
    pg.route('https://services.arcgisonline.com/**', cnt('tile', 200, TILE_PNG, 'image/png'))
    pg.route('https://tile.openstreetmap.org/**', cnt('tile', 200, TILE_PNG, 'image/png'))
    pg.route('https://tiles.openfreemap.org/planet', lambda r: r.fulfill(status=200, body=json.dumps({'tiles': ['https://tiles.openfreemap.org/planet/test/{z}/{x}/{y}.pbf']}), headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}))
    def ofm(route):
        counts['ofm'] += 1
        hit = route.request.url.endswith(f'/{Z}/{TX}/{TY}.pbf')
        route.fulfill(status=200 if hit else 204, body=MVT if hit else b'', headers={'content-type': 'application/vnd.mapbox-vector-tile', 'access-control-allow-origin': '*'})
    pg.route('https://tiles.openfreemap.org/planet/test/**', ofm)
    for h in ('overpass-api.de', 'overpass.private.coffee', 'overpass.kumi.systems'):
        pg.route(f'https://{h}/**', lambda r: r.fulfill(status=504, body='timeout'))
    pg.route('https://maps.mail.ru/**', lambda r: (counts.__setitem__('overpass', counts['overpass'] + 1), held.append(r)))
    pg.route('https://nominatim.openstreetmap.org/search**', cnt('nom_s', 200, json.dumps([{'lat': str(LAT + 0.01), 'lon': str(LON + 0.01), 'name': 'Test Museum', 'display_name': 'Test Museum, Test Road, Kolkata, India', 'category': 'tourism', 'type': 'museum', 'boundingbox': [str(LAT + 0.0099), str(LAT + 0.0101), str(LON + 0.0099), str(LON + 0.0101)]}, {'lat': str(LAT - 0.2), 'lon': str(LON), 'name': 'Test Museum Annex', 'display_name': 'Test Museum Annex, Elsewhere', 'category': 'tourism', 'type': 'museum'}]), 'application/json'))
    pg.route('https://nominatim.openstreetmap.org/reverse**', cnt('nom_r', 200, json.dumps({'display_name': '12, Test Lane, Bowbazar, Kolkata, 700073, India', 'name': ''}), 'application/json'))
    pg.route('https://maps.google.com/**', cnt('gmap', 200, '<html><body style="background:#cde">GOOGLE EMBED</body></html>', 'text/html'))
    pg.route('https://www.youtube.com/iframe_api', cnt('yt_api', 200, YT_API, 'text/javascript'))
    pg.route('https://www.youtube.com/embed/**', cnt('yt_embed', 200, '<html><body style="background:#000;color:#fff">YT EMBED</body></html>', 'text/html'))
    pg.route('https://i.ytimg.com/**', lambda r: r.fulfill(status=200, body=TILE_PNG, headers={'content-type': 'image/png'}))

SETTINGS = {'manualLocation': {'lat': LAT, 'lon': LON}, 'paneA': 'loc', 'base': 'vector', 'layers': {'sats': False, 'aircraft': True, 'storms': True, 'quakes': True, 'stars': True, 'constellations': True, 'planets': True, 'night': True, 'borders': True, 'labels': True}}
with sync_playwright() as p:
    br = p.chromium.launch()
    for name, vp in (('desktop', {'width': 1366, 'height': 800}), ('phone', {'width': 390, 'height': 844})):
        pg = br.new_page(viewport=vp, device_scale_factor=2 if name == 'phone' else 1, is_mobile=name == 'phone', has_touch=name == 'phone')
        pg.on('pageerror', lambda e: errors.append(str(e))); routes(pg)
        pg.add_init_script(f"try {{ if (location.port === '{PORT10}' && !sessionStorage.getItem('init')) {{ localStorage.clear(); localStorage.setItem('zops.settings.v1', JSON.stringify({json.dumps(SETTINGS)})); sessionStorage.setItem('init', '1'); }} }} catch (_) {{}}")
        pg.goto(f'http://127.0.0.1:{PORT10}/'); pg.wait_for_timeout(5000)
        # ── 5.3.1: no separate map view; the map is in the globe, the flat map and City 3D; no key anywhere
        tabs_v = pg.evaluate("[...document.querySelectorAll('#tabs button[data-v]')].map(b => b.dataset.v)")
        st = pg.evaluate("(() => ({ kind: ZOPS.panes.A.kind, base: ZOPS.S.base }))()")
        check(f'{name}: no separate map tab; an old “loc” view opens the flat map; old “vector” base → dark street map', 'loc' not in tabs_v and st['kind'] == 'flat' and st['base'] == 'dark', f'{tabs_v} {st}')
        check(f'{name}: no Google key anywhere (Setup has no map key, no Google embed)', pg.evaluate("!('googleMaps' in ZOPS.S.keys) && !document.querySelector('iframe[src*=\"google.com/maps\"]')"))
        pg.wait_for_timeout(800)
        cb = pg.locator('#paneA canvas').first.bounding_box(); shot = pg.screenshot(clip={'x': cb['x'] + cb['width'] * 0.3, 'y': cb['y'] + cb['height'] * 0.4, 'width': 4, 'height': 4})
        from PIL import Image; import io; px = Image.open(io.BytesIO(shot)).convert('RGB').getpixel((1, 1))
        check(f'{name}: flat map draws the street-map tiles', counts['tile'] > 4 and abs(px[0] - 14) + abs(px[1] - 22) + abs(px[2] - 34) < 40, f"{counts['tile']} tiles, pixel {px}")
        # globe: tiles bent onto the sphere, deep zoom to street level
        before = counts['tile']; pg.click('#tabs button[data-v="globe"]'); pg.wait_for_timeout(1500)
        g1 = pg.evaluate("(() => { const v = ZOPS.panes.A.view; return { z: v.baseZ, n: v.baseDrawn } })()")
        check(f'{name}: globe draws the map tiles too (cells mapped onto the sphere)', counts['tile'] >= before and g1['n'] and g1['n'] > 4, str(g1))
        pg.evaluate("(() => { const v = ZOPS.panes.A.view; v.k = v.kForZoom(16); v.rot = [-%f, -%f]; v.dirty = true; })()" % (LON, LAT)); pg.wait_for_timeout(1500)
        g2 = pg.evaluate("(() => { const v = ZOPS.panes.A.view; return { z: v.baseZ, n: v.baseDrawn, k: v.k } })()")
        check(f'{name}: globe zooms to street level (tile zoom 16)', g2['z'] == 16 and g2['n'] > 0, str(g2))
        pg.screenshot(path=f'{OUT}/{name}_01_globe_street.png')
        # Map panel: pick the base map for every view
        pg.click('#btnMap'); pg.wait_for_timeout(400)
        pg.click('#mapPanel [data-mbase="satellite"]'); pg.wait_for_timeout(1200)
        check(f'{name}: Map panel → Satellite: globe switches to Esri imagery and the choice is saved', pg.evaluate("JSON.parse(localStorage.getItem('zops.settings.v1')).base") == 'satellite' and counts['esri'] > 0, str(counts['esri']))
        pg.click('#mapPanel [data-mbase="dark"]'); pg.wait_for_timeout(300)
        pg.evaluate("document.querySelector('#drawer-map .close').click()"); pg.wait_for_timeout(200)
        # tap an empty spot → place card with the address and Google links (no key)
        box = pg.locator('#paneA canvas').first.bounding_box(); before_r = counts['nom_r']
        free = pg.evaluate("(() => { const v = ZOPS.panes.A.view; for (let fy = 0.3; fy < 0.7; fy += 0.05) for (let fx = 0.35; fx < 0.65; fx += 0.05) { const x = v.w * fx, y = v.h * fy; if (!v.hits.some(h => Math.hypot(h.x - x, h.y - y) < 40)) return [x, y]; } return [v.w * 0.45, v.h * 0.45]; })()")
        if pg.evaluate("!!ZOPS.S.sel"): pg.evaluate("ZOPS.select(null)")
        pg.mouse.click(box['x'] + free[0], box['y'] + free[1]); pg.wait_for_timeout(1500)
        card = pg.inner_text('#card'); hrefs = pg.eval_on_selector_all('#card a', 'a => a.map(x => x.href)')
        check(f'{name}: tap an empty spot → place card with its address (OpenStreetMap)', counts['nom_r'] == before_r + 1 and 'Test Lane' in card and 'PLACE' in card, card[:160].replace('\n', ' | '))
        check(f'{name}: place card links: Google Maps / Directions / Street View (plain links, no key)', any('google.com/maps/search/?api=1' in h for h in hrefs) and any('/maps/dir/?api=1&destination=' in h for h in hrefs) and any('map_action=pano' in h for h in hrefs) and not any('key=' in h for h in hrefs), str(hrefs)[:160])
        # nearby around that point (move it onto the test tile first)
        pg.evaluate("(() => { const p = ZOPS.S.data.places[0]; p.lat = %f; p.lon = %f; })()" % (LAT, LON))
        pg.click('#card [data-act="near"][data-cat="hospital"]'); pg.wait_for_timeout(1500)
        card = pg.inner_text('#card')
        check(f'{name}: Nearby → hospitals from OpenStreetMap, nearest first, pinned on the map', '2 hospitals' in card and card.index('Test General Hospital') < card.index('Second Clinic') and pg.evaluate("ZOPS.panes.A.view.hits.filter(h => h.kind === 'place').length") >= 1, card[-220:].replace('\n', ' | '))
        pg.click('#card [data-act="nearsel"] >> nth=0'); pg.wait_for_timeout(1500)
        card = pg.inner_text('#card'); k = pg.evaluate("ZOPS.panes.A.view.k / ZOPS.panes.A.view.kForZoom(16)")
        check(f'{name}: tap a nearby place → its own card, the globe flies to it at street level', 'Test General Hospital' in card and 'Test Lane' in card and k > 0.95, f'{k:.2f} | ' + card[:100].replace('\n', ' | '))
        pg.screenshot(path=f'{OUT}/{name}_02_place_nearby.png')
        pg.evaluate("ZOPS.select(null); ZOPS.S.data.nearby = null; ZOPS.S.data.places = []"); pg.wait_for_timeout(200)
        # ── City 3D: tiles first, then Overpass detail
        pg.click('#tabs button[data-v="city"]'); t0 = time.time(); pg.wait_for_timeout(900)
        c1 = pg.evaluate("(() => { const v = ZOPS.panes.A.view; return { c: v.center, n: v.data?.buildings.length || 0, src: v.data?.buildings[0]?.src, status: v.status, detail: v.detail } })()")
        check(f'{name}: City 3D shows vector-tile buildings in < 1 s while Overpass still loads', c1['n'] == 64 and c1['src'] == 'tile' and c1['detail'] == 'loading' and 'OpenFreeMap' in c1['status'], f"{c1['n']} {c1['src']} {c1['detail']} {c1['c']} {c1['status'][:90]}")
        check(f'{name}: City 3D ground shows the same street map (tiles under the buildings)', (pg.evaluate("ZOPS.panes.A.view.groundTiles") or 0) > 0, str(pg.evaluate("ZOPS.panes.A.view.groundTiles")))
        est = pg.evaluate("ZOPS.panes.A.view.data.buildings.filter(b => b.spec.est.includes('height')).length")
        check(f'{name}: tile height 5 m (= no height in OSM) is marked ESTIMATED, 26/48 m are real', est == 21, str(est))
        release(); pg.wait_for_timeout(1200)
        c2 = pg.evaluate("(() => { const v = ZOPS.panes.A.view; const ch = v.data.buildings.find(b => b.name === 'Test Church'); return { n: v.data.buildings.length, detail: v.detail, roof: ch && ch.mesh.shape, peak: ch && ch.mesh.peak, dome: v.data.buildings.find(b => b.id === 9002)?.mesh.shape, status: v.status } })()")
        check(f'{name}: Overpass detail replaces it: gabled church (3 floors + 6 m roof), dome', c2['detail'] == 'maps.mail.ru' and c2['roof'] == 'gabled' and abs(c2['peak'] - 15.6) < 1e-6 and c2['dome'] == 'dome', str(c2)[:200])
        pg.screenshot(path=f'{OUT}/{name}_04_city.png')
        # tap the church
        pt = pg.evaluate("(() => { const v = ZOPS.panes.A.view; v.dirty = true; v.draw(performance.now()); const f = v.faceHits.filter(h => h.b.name === 'Test Church').pop(); if (!f) return null; const x = f.qs.reduce((a, q) => a + q[0], 0) / f.qs.length, y = f.qs.reduce((a, q) => a + q[1], 0) / f.qs.length; const r = v.canvas.getBoundingClientRect(); return [r.left + x, r.top + y] })()")
        if pt: pg.mouse.click(pt[0], pt[1]); pg.wait_for_timeout(500)
        bi = pg.inner_text('#paneA .city-ui') if pt else ''
        check(f'{name}: tap a building → its parametric data + OSM way link', 'Test Church' in bi and 'gabled' in bi and 'OSM way 9001' in bi, bi[-200:].replace('\n', ' | '))
        pg.click('#paneA .city-ui [data-c="params"]'); pg.wait_for_timeout(200)
        pg.evaluate("(() => { const s = document.querySelector('#paneA .city-ui [data-c=scale]'); s.value = '2'; s.dispatchEvent(new Event('input', { bubbles: true })); })()"); pg.wait_for_timeout(400)
        pk = pg.evaluate("ZOPS.panes.A.view.data.buildings.find(b => b.name === 'Test Church').mesh.peak")
        check(f'{name}: height ×2 parameter regenerates the meshes and is saved', abs(pk - 31.2) < 1e-6 and pg.evaluate("JSON.parse(localStorage.getItem('zops.settings.v1')).city3d.scale") == 2, str(pk))
        pg.evaluate("(() => { const s = document.querySelector('#paneA .city-ui [data-c=scale]'); s.value = '1'; s.dispatchEvent(new Event('input', { bubbles: true })); })()"); pg.wait_for_timeout(300)
        # ── live video: the camera player must survive the card's once-a-second refresh
        pg.evaluate("""(() => { const S = ZOPS.S; S.data.layers.cctv = { t: Date.now(), items: [{ kind: 'ge', layer: 'cctv', id: 'cctv:t1', name: 'Test YT Cam', lat: %f, lon: %f, cam: true, fields: {}, raw: { id: 't1', name: 'Test YT Cam', videoUrl: 'https://www.youtube.com/watch?v=rulGLEdCHZU', ytChannel: 'UCsvVB0izExckoxLqPIYla6Q' } }] }; ZOPS.select('ge', 'cctv:t1'); })()""" % (LAT, LON))
        pg.wait_for_timeout(1500)
        pg.evaluate("document.querySelector('#card .card-media iframe').__mark = 'same'")
        pg.wait_for_timeout(3200)
        ifr = pg.evaluate("(() => { const f = document.querySelector('#card .card-media iframe'); return f ? { mark: f.__mark || null, src: f.src } : null })()")
        check(f'{name}: camera player is NOT rebuilt by the 1-s card refresh (5.2 bug)', ifr and ifr['mark'] == 'same', str(ifr)[:120])
        check(f'{name}: YouTube watch link played as an embed (with API, muted autoplay)', ifr and '/embed/rulGLEdCHZU?' in ifr['src'] and 'enablejsapi=1' in ifr['src'] and 'mute=1' in ifr['src'], (ifr or {}).get('src', '')[:120])
        check(f'{name}: YouTube player API attached once, stream reported playing', pg.evaluate("window.__ytPlayers") == 1 and not pg.locator('#card .lmsg:visible').count())
        # an ended stream (YouTube error 150) → the channel's current live stream, automatically
        pg.evaluate("""(() => { const S = ZOPS.S; S.data.layers.cctv.items.push({ kind: 'ge', layer: 'cctv', id: 'cctv:t2', name: 'Ended Cam', lat: %f, lon: %f, cam: true, fields: {}, raw: { id: 't2', name: 'Ended Cam', videoUrl: 'https://www.youtube.com/embed/DEADVID0000?autoplay=1', ytChannel: 'UCsvVB0izExckoxLqPIYla6Q' } }); ZOPS.select('ge', 'cctv:t2'); })()""" % (LAT, LON))
        pg.wait_for_timeout(3500)
        s3 = pg.get_attribute('#card .card-media iframe', 'src') or ''; ft = pg.inner_text('#card .card-media')
        check(f'{name}: ended stream → falls back to the camera channel’s live stream', 'live_stream?channel=UCsvVB0izExckoxLqPIYla6Q' in s3 and 'first one had ended' in ft, s3[:100] + ' | ' + ft[:80])
        pg.evaluate("ZOPS.select(null)"); pg.wait_for_timeout(300)
        # ── Live drawer: news by channel, your own links
        pg.click('#btnLive') if name == 'desktop' else pg.evaluate("document.querySelector('#btnLive').click()"); pg.wait_for_timeout(500)
        pg.click('#liveBody [data-tv="ndtv"]'); pg.wait_for_timeout(800)
        s1 = pg.get_attribute('#livePlayer iframe', 'src') or ''
        check(f'{name}: News TV plays the channel’s live video (checked 22 Dec 2026)', '/embed/ZXfUxtOd33c?' in s1, s1[:110])
        pg.click('#liveTabs [data-ltab="mine"]'); pg.wait_for_timeout(300)
        pg.fill('#myCamForm input[name=url]', 'javascript:alert(1)'); pg.click('#myCamForm button[value=save]'); pg.wait_for_timeout(300)
        check(f'{name}: unsafe link refused with the reason', 'not allowed' in pg.inner_text('#liveBody') and not pg.evaluate("ZOPS.S.myCams.length"))
        pg.fill('#myCamForm input[name=url]', 'https://youtu.be/rulGLEdCHZU'); pg.fill('#myCamForm input[name=name]', 'Harbour'); pg.select_option('#myCamForm select[name=where]', 'me'); pg.click('#myCamForm button[value=save]'); pg.wait_for_timeout(800)
        mc = pg.evaluate("JSON.parse(localStorage.getItem('zops.settings.v1')).myCams")
        s2 = pg.get_attribute('#livePlayer iframe', 'src') or ''
        check(f'{name}: your link saved (with your location) and playing', len(mc) == 1 and mc[0]['name'] == 'Harbour' and abs(mc[0]['lat'] - LAT) < 1e-6 and '/embed/rulGLEdCHZU' in s2, str(mc)[:120])
        pg.fill('#myCamForm input[name=url]', 'https://v.angelcam.com/iframe?v=v8ypjkxzy6'); pg.click('#myCamForm button[value=play]'); pg.wait_for_timeout(500)
        sb = pg.get_attribute('#livePlayer iframe', 'sandbox') or ''
        check(f'{name}: other web pages play sandboxed (no top navigation, no pop-ups)', 'allow-scripts' in sb and 'allow-top-navigation' not in sb and 'allow-popups' not in sb, sb)
        pg.screenshot(path=f'{OUT}/{name}_05_live.png')
        pg.evaluate("document.querySelector('#drawer-live .close')?.click()"); pg.wait_for_timeout(300)
        check(f'{name}: closing the Live panel stops the player', pg.locator('#livePlayer iframe').count() == 0)
        # your camera shows on the flat map / globe
        pg.click('#tabs button[data-v="flat"]'); pg.wait_for_timeout(900)
        pg.evaluate("(() => { const v = ZOPS.panes.A.view; v.cLon = %f; v.cLat = %f; v.k = 4000; v.dirty = true; v.draw(); })()" % (LON, LAT))
        check(f'{name}: your saved camera is a tappable marker on the map', pg.evaluate("ZOPS.panes.A.view.hits.some(h => h.kind === 'mycam')"))
        pg.evaluate("(() => { const h = ZOPS.panes.A.view.hits.find(h => h.kind === 'mycam'); ZOPS.select('mycam', h.id); })()"); pg.wait_for_timeout(1200)
        check(f'{name}: tapping it opens its card with the player', 'YOUR CAMERA' in pg.inner_text('#card') and '/embed/rulGLEdCHZU' in (pg.get_attribute('#card .card-media iframe', 'src') or ''))
        pg.close()
    # ── god-mode flicker: during one drag on a slow device the frames must not alternate light/full
    pg = br.new_page(viewport={'width': 1366, 'height': 800}); routes(pg); pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.add_init_script("localStorage.clear()"); pg.goto(f'http://127.0.0.1:{PORT10}/'); pg.wait_for_timeout(5000)
    pg.click('#btnGod'); pg.wait_for_timeout(3000)
    pg.evaluate("""(() => { const v = ZOPS.panes.A.view, d = v.draw.bind(v); window.__seq = []; v.draw = function () { const t = performance.now(); while (performance.now() - t < (v.fast ? 6 : 40)) {} window.__seq.push(v.fast ? 1 : 0); return d(); }; })()""")
    box = pg.locator('#paneA canvas').first.bounding_box(); cx, cy = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
    pg.mouse.move(cx, cy); pg.mouse.down()
    for i in range(60): pg.mouse.move(cx + i * 4, cy + i * 2); pg.wait_for_timeout(16)
    pg.mouse.up(); pg.wait_for_timeout(800)
    seq = pg.evaluate("window.__seq"); flips = sum(1 for a, b in zip(seq, seq[1:]) if a != b)
    check('god mode on a slow device: light frames chosen once per drag (≤ 3 switches)', len(seq) > 5 and flips <= 3, f'{len(seq)} frames, {flips} switches')
    pg.close(); br.close()
# ── PC launcher media proxy: only with the per-run token, never to private addresses
def get(path):
    try: return urllib.request.urlopen(f'http://127.0.0.1:{PORT10}{path}', timeout=10).status
    except urllib.error.HTTPError as e: return e.code
html = urllib.request.urlopen(f'http://127.0.0.1:{PORT10}/').read().decode()
tok = html.split('window.ZOPS_MEDIA="')[1].split('"')[0] if 'ZOPS_MEDIA="' in html else ''
check('PC media proxy: page gets a token; no token → 403; private address → 403', len(tok) >= 20 and get('/media?u=https%3A%2F%2Fexample.com%2Fa.m3u8') == 403 and get(f'/media?t={tok}&u=http%3A%2F%2F127.0.0.1%3A{PORT10}%2F__zops') == 403)
check('no page errors', not errors, '; '.join(errors)[:300])
print(f"\n{sum(1 for _, ok in results if ok)}/{len(results)} passed"); sys.exit(0 if all(ok for _, ok in results) else 1)
