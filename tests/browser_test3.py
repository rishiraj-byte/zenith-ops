"""v3 end-to-end test: CITY 3D (OSM buildings, simulated traffic, live objects), drone Remote ID bridge, Galilean
moons, Meteor Watch on a synthetic camera stream, Guardian + YouTube keys, country lookup.
Usage: python3 -I browser_test3.py [outdir]"""
import json, os, socket, subprocess, sys, time, urllib.parse
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp/zops_shots3'; os.makedirs(OUT, exist_ok=True)
src2 = open(os.path.join(HERE, 'browser_test2.py')).read()
exec(src2[src2.index('def body(path)'):src2.index('with sync_playwright()')].replace('PORT', 'PORT3'), globals())
M1 = os.path.join(HERE, 'mocks'); M2 = os.path.join(HERE, 'mocks2')
PORT3 = 8803; results, errors = [], []
def check(name, cond, detail=''):
    results.append((name, bool(cond))); print(('PASS ' if cond else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))
Y4M = os.path.join(OUT, 'streak.y4m'); subprocess.run([sys.executable, '-I', os.path.join(HERE, 'make_streak_y4m.py'), Y4M], check=True)
srv = subprocess.Popen([sys.executable, '-I', os.path.join(HERE, '..', 'pc', 'zenith_ops.py'), '--no-browser', '--port', str(PORT3)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
import atexit; atexit.register(srv.terminate)
for _ in range(50):
    try: socket.create_connection(('127.0.0.1', PORT3), 0.2).close(); break
    except OSError: time.sleep(0.1)
LAT, LON = 22.5726, 88.3639
def overpass(route):
    els = []
    for i in range(6):
        for j in range(6):
            la, lo = LAT - 0.0025 + i * 0.001, LON - 0.0025 + j * 0.001
            ring = [(la, lo), (la, lo + 0.0004), (la + 0.0003, lo + 0.0004), (la + 0.0003, lo), (la, lo)]
            tags = {'building': 'yes', 'height': str(10 + 5 * ((i + j) % 6))} if (i + j) % 3 else {'building': 'house'}
            els.append({'type': 'way', 'id': 1000 + i * 6 + j, 'tags': tags, 'geometry': [{'lat': a, 'lon': b} for a, b in ring]})
    for k in range(5):
        els.append({'type': 'way', 'id': 5000 + k, 'tags': {'highway': ['primary', 'residential', 'secondary', 'tertiary', 'motorway'][k]}, 'geometry': [{'lat': LAT - 0.003 + k * 0.0013, 'lon': LON - 0.004 + t * 0.0008} for t in range(11)]})
    route.fulfill(status=200, body=json.dumps({'version': 0.6, 'elements': els}), headers={'content-type': 'application/json', 'access-control-allow-origin': '*'})
guardian = {'response': {'status': 'ok', 'results': [{'id': 'world/2026/nov/23/test', 'webTitle': 'Guardian test headline: missile test reported', 'webUrl': 'https://www.theguardian.com/world/2026/nov/23/test', 'webPublicationDate': '2026-11-23T08:00:00Z', 'sectionName': 'World news'}]}}
youtube = {'items': [{'id': {'videoId': 'abcDEF12345'}, 'snippet': {'title': 'Tokyo Shibuya Crossing Live Camera 24/7', 'description': '', 'channelTitle': 'Test Cams'}}]}
def hexframe():
    m = lambda: bytearray(25)
    def le(b, i, v, n): v &= (1 << (8 * n)) - 1; b[i:i + n] = v.to_bytes(n, 'little')
    basic = m(); basic[0] = 0x02; basic[1] = (1 << 4) | 2; basic[2:2 + 8] = b'TESTUAS1'
    loc = m(); loc[0] = 0x12; loc[1] = (2 << 4) | (1 << 2); loc[2] = 45; loc[3] = 40; loc[4] = 4
    le(loc, 5, round((LAT + 0.0015) * 1e7), 4); le(loc, 9, round((LON + 0.001) * 1e7), 4); le(loc, 13, round((95 + 1000) * 2), 2); le(loc, 15, round((92 + 1000) * 2), 2); le(loc, 17, round((80 + 1000) * 2), 2)
    sysm = m(); sysm[0] = 0x42; sysm[1] = 1; le(sysm, 2, round((LAT + 0.0005) * 1e7), 4); le(sysm, 6, round((LON + 0.0005) * 1e7), 4)
    pack = bytearray([0xf2, 25, 3]) + basic + loc + sysm
    return (bytes([0x0d, 1]) + pack).hex()
with sync_playwright() as p:
    br = p.chromium.launch(args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', f'--use-file-for-fake-video-capture={Y4M}'])
    ctx = br.new_context(viewport={'width': 1300, 'height': 820}, geolocation={'latitude': LAT, 'longitude': LON, 'accuracy': 15}, permissions=['geolocation', 'camera'])
    page = ctx.new_page()
    page.on('console', lambda m: m.type == 'error' and errors.append('console: ' + m.text)); page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    mock(page)
    for base in ('https://overpass.private.coffee/api/interpreter**', 'https://overpass-api.de/api/interpreter**', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter**'): page.route(base, overpass)
    page.route('https://content.guardianapis.com/search**', lambda r: r.fulfill(status=200, body=json.dumps(guardian), headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}))
    page.route('https://www.googleapis.com/youtube/v3/search**', lambda r: r.fulfill(status=200, body=json.dumps(youtube), headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}))
    page.goto(f'http://127.0.0.1:{PORT3}/')
    page.evaluate("""localStorage.clear(); localStorage.setItem('zops.settings.v1', JSON.stringify({paneA:'city', geLayers:{cctv:1}, keys:{youtube:'TESTKEY', guardian:'TESTKEY', firebaseUrl:'', cacheSecret:''}, layers:{sats:true,aircraft:true,storms:true,quakes:true,stars:true,constellations:true,planets:true,night:true,borders:true,labels:true,launches:true,fireballs:true,dso:true,meteors:true,drones:true}}))""")
    page.reload(); page.wait_for_timeout(7000)
    # ── CITY 3D
    cv = page.evaluate("(() => { const v = ZOPS.panes.A.view; return { kind: ZOPS.panes.A.kind, b: v.data?.buildings.length, r: v.data?.roads.length, est: v.data?.buildings.filter(x=>x.spec.est.includes('height')).length, parts: v.particles.length, status: v.status } })()")
    check('CITY 3D mounted with OSM buildings', cv['kind'] == 'city' and cv['b'] == 36 and cv['r'] == 5, str(cv))
    check('CITY 3D flags estimated heights; simulated traffic OFF by default (5.3: real data only)', cv['est'] == 12 and 'HEIGHT ESTIMATED' in cv['status'] and 'SIMULATION' not in cv['status'] and not page.evaluate("ZOPS.panes.A.view.traffic"), cv['status'][:160])
    page.check('#paneA .city-ui [data-c="traffic"]'); page.wait_for_timeout(300)
    check('CITY 3D: traffic simulation can be switched on and is then labelled', page.evaluate("ZOPS.panes.A.view.traffic") and 'SIMULATION' in page.evaluate("ZOPS.panes.A.view.status") or 'SIMULATION' in page.inner_text('#paneA .city-ui'), page.inner_text('#paneA .city-ui')[:120])
    px = page.evaluate("(() => { const c = document.querySelector('#paneA canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const s = new Set(); for (let i = 0; i < d.length; i += 4 * 97) s.add(d[i] + ',' + d[i+1] + ',' + d[i+2]); return s.size })()")
    check('CITY 3D canvas renders shaded faces', px > 40, f'{px} distinct colours sampled')
    page.screenshot(path=os.path.join(OUT, 'v3_city3d.png'))
    # ── drones via the Android BLE bridge callback
    page.evaluate(f"window.__zRid('AA:BB:CC:00:11:22', -61, '{hexframe()}')"); page.wait_for_timeout(600)
    dr = page.evaluate("ZOPS.S.data.drones.map(d => ({id:d.id, name:d.name, alt:d.altGeo, h:d.height, op:d.opLat, el:d.el}))")
    check('Remote ID frame → drone entity', len(dr) == 1 and dr[0]['name'] == 'TESTUAS1' and dr[0]['alt'] == 92, str(dr))
    page.wait_for_timeout(400)
    hit = page.evaluate("ZOPS.panes.A.view.hits.some(h => h.kind === 'drone')")
    check('drone drawn in CITY 3D at its height', hit)
    page.evaluate("ZOPS.select('drone', 'AA:BB:CC:00:11:22')"); page.wait_for_timeout(1300)
    card = page.inner_text('#card')
    check('drone card (UAS ID, height, operator)', 'TESTUAS1' in card and '80.0 m above ground' in card and 'Operator' in card, card[:200].replace('\n', ' | '))
    page.screenshot(path=os.path.join(OUT, 'v3_city_drone.png'))
    page.evaluate("ZOPS.setView('A', 'flat')"); page.wait_for_timeout(1500)
    check('drone on the flat map', page.evaluate("ZOPS.panes.A.view.hits.some(h => h.kind === 'drone')"))
    # ── country lookup (named test polygon around Kolkata, d3 clockwise winding)
    page.evaluate("""ZOPS.S.data.world.countries = {type:'FeatureCollection', features:[{type:'Feature', properties:{name:'India'}, geometry:{type:'Polygon', coordinates:[[[80,15],[80,30],[95,30],[95,15],[80,15]]]}}]}""")
    page.evaluate("ZOPS.select(null); ZOPS.select('drone', 'AA:BB:CC:00:11:22')"); page.wait_for_timeout(1200)
    check('Country below row', 'Country below' in page.inner_text('#card') and 'India' in page.inner_text('#card'))
    # ── Jupiter's moons
    jm = page.evaluate("ZOPS.S.data.jmoons.map(m => [m.name, +m.X.toFixed(2), Number.isFinite(m.az)])")
    check('4 Galilean moons computed with sky positions', len(jm) == 4 and all(x[2] for x in jm), str(jm))
    page.evaluate("ZOPS.select('body', 'jupiter')"); page.wait_for_timeout(1200)
    check('Jupiter card shows Galilean moons', 'GALILEAN MOONS' in page.inner_text('#card') and page.locator('#card svg').count() == 1)
    page.click('#btnSky'); page.wait_for_timeout(1200)
    sky = page.inner_text('#skyPanel')
    check('Sky drawer: Jupiter moons + Meteor Watch log', "GALILEAN MOONS" in sky.upper() and 'METEOR WATCH LOG' in sky, '')
    page.click('#drawer-sky .close')
    # ── Intel: Guardian key
    page.click('#btnIntel'); page.wait_for_timeout(4000)
    check('Guardian articles in the Intel wire (key set)', 'Guardian test headline' in page.inner_text('#intelPanel'))
    page.click('#drawer-intel .close')
    # ── YouTube discovery in the CCTV layer
    page.wait_for_timeout(1500)
    yt = page.evaluate("(ZOPS.S.data.layers.cctv?.items || []).filter(x => /yt-live-abcDEF12345/.test(x.id)).map(x => [x.name, x.lat.toFixed(2), x.lon.toFixed(2)])")
    check('YouTube live cam discovered + geolocated (GodsEye feedDiscovery)', len(yt) == 1, str(yt))
    # ── AR: drone + Meteor Watch on the synthetic camera stream
    page.evaluate("ZOPS.select(null); ZOPS.setView('A', 'ar')"); page.wait_for_timeout(1000)
    page.click('#btnMeteor'); page.wait_for_timeout(9000)
    ml = page.evaluate("(ZOPS.S.meteorLog || []).map(d => ({sh: d.shower, len: +d.lenDeg.toFixed(1), frames: d.frames, dir: d.direction}))")
    check('Meteor Watch detects the synthetic streak', len(ml) >= 1 and all(d['len'] > 2 for d in ml), str(ml[:3]))
    check('Meteor Watch ignores the static star field (≤ 1 per 2-s loop)', 1 <= len(ml) <= 6, f'{len(ml)} detections in 9 s')
    page.screenshot(path=os.path.join(OUT, 'v3_meteorwatch.png'))
    page.click('#btnMeteor')
    # Keys UI present
    page.click('#btnLayers'); page.wait_for_timeout(500)
    check('Keys section lists YouTube / Guardian / Firebase (no map key needed)', page.locator('#keyFields input').count() == 4)
    page.click('#drawer-layers .close')
    real = [e for e in errors if 'net::ERR' not in e and 'Failed to load resource' not in e and 'Missing API key' not in e]
    check('no page errors', not real, '; '.join(real[:4]))
    br.close()
srv.terminate()
n = sum(1 for _, ok in results if ok); print(f'\n{n}/{len(results)} checks passed'); sys.exit(0 if n == len(results) else 1)
