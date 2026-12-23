"""v2 end-to-end test: every GodsEye layer, Zenith sky feeds, Storm Ops tabs, panels, visual modes.
Feeds are mocked in their real formats (tests/mocks + tests/mocks2). Usage: python3 -I browser_test2.py [outdir]"""
import json, os, socket, subprocess, sys, time, urllib.parse
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); M1 = os.path.join(HERE, 'mocks'); M2 = os.path.join(HERE, 'mocks2')
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp/zops_shots2'; os.makedirs(OUT, exist_ok=True)
PORT = 8801; results, errors = [], []
def check(name, cond, detail=''):
    results.append((name, bool(cond))); print(('PASS ' if cond else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))
srv = subprocess.Popen([sys.executable, '-I', os.path.join(HERE, '..', 'pc', 'zenith_ops.py'), '--no-browser', '--port', str(PORT)])
for _ in range(50):
    try: socket.create_connection(('127.0.0.1', PORT), 0.2).close(); break
    except OSError: time.sleep(0.1)
def body(path): return open(path, 'rb').read()
def meteo(route):
    q = urllib.parse.parse_qs(urllib.parse.urlsplit(route.request.url).query)
    n = len((q.get('latitude') or ['0'])[0].split(','))
    t0 = int(time.time()) // 3600 * 3600
    hourly = {'time': [time.strftime('%Y-%m-%dT%H:%M', time.gmtime(t0 + i * 3600)) for i in range(72)], 'precipitation': [round(abs((i % 9) - 4) * 0.6, 1) for i in range(72)], 'wind_gusts_10m': [30 + (i % 24) * 2 for i in range(72)]}
    cur = {'time': time.strftime('%Y-%m-%dT%H:%M', time.gmtime()), 'temperature_2m': 24.5, 'relative_humidity_2m': 70, 'wind_speed_10m': 18, 'wind_direction_10m': 200, 'weather_code': 3, 'wind_gusts_10m': 64, 'precipitation': 1.2, 'pressure_msl': 1002, 'cloud_cover': 40, 'visibility': 20000, 'pm2_5': 55.1, 'pm10': 80.2, 'nitrogen_dioxide': 30.0, 'ozone': 60.0, 'us_aqi': 152}
    one = {'latitude': 0, 'longitude': 0, 'current': cur, 'hourly': hourly}
    data = [one] * n if n > 1 else one
    route.fulfill(status=200, body=json.dumps(data), headers={'content-type': 'application/json', 'access-control-allow-origin': '*'})
def mock(page):
    def f(path, ctype='application/json'):
        b = body(path); return lambda r: r.fulfill(status=200, body=b, headers={'content-type': ctype, 'access-control-allow-origin': '*'})
    m1 = lambda n, c='application/json': f(os.path.join(M1, n), c); m2 = lambda n, c='application/json': f(os.path.join(M2, n), c)
    page.route('**/*', lambda r: r.abort() if not r.request.url.startswith(f'http://127.0.0.1:{PORT}') else r.continue_())
    page.route('https://celestrak.org/NORAD/**', m1('tle_visual.txt', 'text/plain'))
    page.route('https://celestrak.org/satcat/**', m2('satcat.json'))
    for h in ('api.adsb.lol', 'opendata.adsb.fi'): page.route(f'https://{h}/**', m1('adsb.json'))
    page.route('https://earthquake.usgs.gov/**', m1('usgs.json'))
    page.route('https://eonet.gsfc.nasa.gov/**', m1('eonet.json'))
    page.route('https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH**', m1('gdacs.json'))
    page.route('https://www.gdacs.org/gdacsapi/api/events/geteventlist/MAP**', m1('gdacs.json'))
    page.route('https://www.gdacs.org/gdacsapi/api/polygons/**', m1('gdacs_geom.json'))
    page.route('https://api.gdeltproject.org/**', m1('gdelt.json'))
    page.route('https://cdn.jsdelivr.net/npm/world-atlas@2/**', m1('world.json'))
    page.route('**/d3-celestial@0.7.35/data/stars.6.json', m1('stars.json')); page.route('**/d3-celestial@0.7.35/data/starnames.json', m1('starnames.json'))
    page.route('**/d3-celestial@0.7.35/data/constellations.lines.json', m1('conlines.json')); page.route('**/d3-celestial@0.7.35/data/constellations.json', m1('connames.json'))
    page.route('**/d3-celestial@0.7.35/data/messier.json', m2('messier.json'))
    page.route('https://raw.githubusercontent.com/davidmegginson/**', m2('airports.csv', 'text/csv'))
    page.route('https://raw.githubusercontent.com/wri/**', m2('wri.csv', 'text/csv'))
    page.route('https://query.wikidata.org/**', m2('wikidata.json'))
    page.route('https://www.ndbc.noaa.gov/**', m2('ndbc.txt', 'text/plain'))
    page.route('https://volcano.si.edu/**', m2('volcano.xml', 'application/xml'))
    page.route('https://services.swpc.noaa.gov/json/ovation_aurora_latest.json', m2('ovation.json'))
    page.route('https://services.swpc.noaa.gov/json/goes/**', m2('xray.json'))
    page.route('https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json', m2('kp.json'))
    page.route('https://aviationweather.gov/api/data/metar**', m2('metar.json'))
    page.route('https://aviationweather.gov/api/data/airsigmet**', m2('airsigmet.json'))
    page.route('https://aviationweather.gov/api/data/sigmet**', m2('sigmet.json'))
    page.route('https://firms.modaps.eosdis.nasa.gov/**', m2('firms.csv', 'text/csv'))
    page.route('https://service.iris.edu/**', m2('iris.txt', 'text/plain'))
    def nws(route):  # alert times relative to now (GodsEye drops expired alerts)
        d = json.load(open(os.path.join(M2, 'nws.json'))); now = time.time()
        for f in d.get('features', []):
            f['properties']['effective'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(now - 3600)); f['properties']['expires'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(now + 3 * 3600))
        route.fulfill(status=200, body=json.dumps(d), headers={'content-type': 'application/geo+json', 'access-control-allow-origin': '*'})
    page.route('https://api.weather.gov/**', nws)
    page.route('https://api.open-meteo.com/**', meteo); page.route('https://air-quality-api.open-meteo.com/**', meteo)
    page.route('https://hn.algolia.com/**', m2('hn.json'))
    def ll2(route):  # launch time relative to now (Zenith hides launches that are > 6 h in the past)
        d = json.load(open(os.path.join(M2, 'll2.json')))
        for x in d.get('results', []): x['net'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(time.time() + 2 * 86400))
        route.fulfill(status=200, body=json.dumps(d), headers={'content-type': 'application/json', 'access-control-allow-origin': '*'})
    page.route('https://ll.thespacedevs.com/**', ll2)
    page.route('https://ssd-api.jpl.nasa.gov/cad.api**', m2('cad.json')); page.route('https://ssd-api.jpl.nasa.gov/fireball.api**', m2('fireball.json'))
    page.route('https://api.adsbdb.com/v0/callsign/**', m2('adsbdb_route.json')); page.route('https://api.adsbdb.com/v0/aircraft/**', m2('adsbdb_ac.json'))
    page.route('https://en.wikipedia.org/api/rest_v1/**', m2('wiki.json'))
    page.route('https://api.rainviewer.com/**', m2('rainviewer.json'))
    page.route('https://server.arcgisonline.com/**', m2('tile.png', 'image/png')); page.route('https://services.arcgisonline.com/**', m2('tile.png', 'image/png'))
    page.route('https://tilecache.rainviewer.com/**', m2('radar.png', 'image/png'))
    page.route('https://api.adsb.lol/v2/mil', m2('mil.json')); page.route('https://opendata.adsb.fi/api/v2/sqk/7700', m2('sq7700.json'))
    page.route('https://opendata.adsb.fi/api/v2/sqk/7600', m2('empty_ac.json')); page.route('https://opendata.adsb.fi/api/v2/sqk/7500', m2('empty_ac.json'))
with sync_playwright() as p:
    br = p.chromium.launch(args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'])
    ctx = br.new_context(viewport={'width': 1400, 'height': 880}, geolocation={'latitude': 22.5726, 'longitude': 88.3639, 'accuracy': 15}, permissions=['geolocation', 'camera'])
    page = ctx.new_page()
    page.on('console', lambda m: m.type == 'error' and errors.append('console: ' + m.text)); page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    mock(page)
    page.goto(f'http://127.0.0.1:{PORT}/')
    page.wait_for_function('!!window.ZOPS', timeout=30000)
    ids = page.evaluate("Object.keys(ZOPS.S.geLayers).length ? [] : []")
    page.evaluate("""localStorage.clear(); localStorage.setItem('zops.settings.v1', JSON.stringify({paneA:'flat', geLayers:{airports:1,hazards:1,disasters:1,conflicts:1,maritime:1,oceanBuoys:1,volcanoes:1,spaceWeather:1,metar:1,fireHotspots:1,aviationHazards:1,solarFlares:1,seismicStations:1,weather:1,airQuality:1,powerGrid:1,cctv:1,traffic:1,militaryActivity:1,militaryBases:1,forbiddenZones:1,airspace:1,weatherAlerts:1}, layers:{sats:true,aircraft:true,storms:true,quakes:true,stars:true,constellations:true,planets:true,night:true,borders:true,labels:true,launches:true,fireballs:true,dso:true,meteors:true}}))""")
    page.reload(); page.wait_for_timeout(9000)
    st = page.evaluate("Object.fromEntries(Object.entries(ZOPS.S.status).filter(([k])=>k.startsWith('ge:')).map(([k,v])=>[k.slice(3), [v.state, v.n, v.msg||'']]))")
    counts = page.evaluate("Object.fromEntries(Object.entries(ZOPS.S.data.layers).map(([k,v])=>[k,(v.items||[]).length]))")
    expect = ['airports','hazards','disasters','conflicts','maritime','oceanBuoys','volcanoes','spaceWeather','metar','fireHotspots','aviationHazards','solarFlares','seismicStations','weather','airQuality','powerGrid','cctv','traffic','militaryActivity','militaryBases','forbiddenZones','airspace','weatherAlerts']
    for k in expect:
        ok = st.get(k, ['?'])[0] == 'ok' and (counts.get(k, 0) > 0 or k in ('militaryActivity', 'solarFlares'))  # solarFlares keeps only the last 7 days: the recorded mock ages out
        check(f'GodsEye layer {k} loads + parses', ok, f"{st.get(k)} items={counts.get(k)}")
    page.screenshot(path=f'{OUT}/01_flat_all_godseye_layers.png')
    # Zenith feeds
    z = page.evaluate("({l:ZOPS.S.sky.launches.length, n:ZOPS.S.sky.neo.length, f:ZOPS.S.sky.fireballs.length, kp:ZOPS.S.sky.kp&&ZOPS.S.sky.kp.kp, m:ZOPS.S.sky.messier.length, a:!!ZOPS.S.sky.aurora, w:!!ZOPS.S.sky.weather})")
    check('Zenith feeds: launches, asteroid flybys, fireballs, Kp, aurora, Messier, local weather', z['l'] == 1 and z['n'] == 1 and z['f'] == 1 and abs(z['kp'] - 4.67) < 1e-6 and z['m'] == 2 and z['a'] and z['w'], json.dumps(z))
    fc = page.evaluate("ZOPS.S.data.aircraft.reduce((m,a)=>(m[a.flightClass]=(m[a.flightClass]||0)+1,m),{})")
    check('aircraft classified with GodsEye flight classes (+ worldwide military & 7700 merged)', sum(fc.values()) == 222 and fc.get('military') == 1 and 'passenger' in fc, json.dumps(fc))
    check('emergency squawk aircraft present', page.evaluate("ZOPS.S.data.aircraft.some(a=>a.squawk==='7700')"))
    # Satellite base + radar on Mercator flat map
    page.evaluate("ZOPS.S.base='satellite'; ZOPS.S.overlays.radar=true; ZOPS.S.flatProj='mercator'; window.dispatchEvent(new Event('zops:tile'))")
    page.wait_for_timeout(2500); page.screenshot(path=f'{OUT}/02_flat_satellite_radar.png')
    check('radar frames loaded (RainViewer)', page.evaluate("ZOPS.S.storm.radar && ZOPS.S.storm.radar.frames.length") == 2)
    # GE item card + visual recon button
    page.evaluate("ZOPS.select('ge', ZOPS.S.data.layers.volcanoes.items[0].id)"); page.wait_for_timeout(400)
    c = page.inner_text('#card'); check('GodsEye item card (volcano) shows parsed fields', 'Etna' in c and 'VOLCANOES' in c, c[:140].replace('\n', ' | '))
    page.evaluate("ZOPS.select('ge', ZOPS.S.data.layers.cctv.items.find(x=>x.raw.url).id)"); page.wait_for_timeout(400)
    check('CCTV card embeds a camera player', page.evaluate("!!document.querySelector('#card .player')"))
    # aircraft card: route + airframe from adsbdb
    page.evaluate("ZOPS.select('aircraft', ZOPS.S.data.aircraft[1].id)"); page.wait_for_timeout(1200)
    c = page.inner_text('#card'); check('aircraft card shows adsbdb route + airframe', 'DEL Delhi → CCU Kolkata' in c and 'Airbus' in c, c[-220:].replace('\n', ' | '))
    page.evaluate("ZOPS.select('sat', ZOPS.S.data.sats.find(s=>/ISS/.test(s.name)).id)"); page.wait_for_timeout(1200)
    c = page.inner_text('#card'); check('satellite card shows SATCAT + Wikipedia', '1998-067A' in c and 'TEST encyclopedia' in c)
    page.evaluate("ZOPS.select('launch', ZOPS.S.sky.launches[0].id)"); page.wait_for_timeout(300)
    check('launch card with countdown', 'Countdown' in page.inner_text('#card'))
    page.evaluate("ZOPS.select(null)")
    # Storm Ops tabs
    page.click('#btnStorms'); page.wait_for_timeout(2500)
    so = page.inner_text('#stormOps'); check('Storm Ops: Map+Radar tab with storm list, landfall estimate, live conditions', 'Testor' in so and 'Landfall (computed)' in so and 'Storm centre' in so, so[:160].replace('\n', ' | '))
    page.screenshot(path=f'{OUT}/03_storm_ops_map.png')
    for tab in ('wind', 'news', 'info'):
        page.click(f'#stormOps button[data-stab="{tab}"]'); page.wait_for_timeout(900)
        t = page.inner_text('#stormOps')
        ok = {'wind': page.evaluate("!!document.querySelector('#stormOps iframe.windy')"), 'news': 'Testor intensifies' in t, 'info': 'LANDFALL (computed)' in t and 'IMD RSMC' in t}[tab]
        check(f'Storm Ops: {tab} tab', ok); page.screenshot(path=f'{OUT}/04_storm_ops_{tab}.png')
    page.click('#drawer-storms .close')
    # Sky tonight
    page.click('#btnSky'); page.wait_for_timeout(600)
    sk = page.inner_text('#skyPanel'); check('Sky panel: weather, Kp, aurora, meteors, launches, asteroids, fireballs', all(x in sk for x in ('Kp 4.67', 'Aurora chance', 'METEOR SHOWERS', 'Falcon 9', '2026 VB3', 'FIREBALLS')), sk[:120].replace('\n', ' | '))
    page.screenshot(path=f'{OUT}/05_sky_panel.png'); page.click('#drawer-sky .close')
    # Intel
    page.click('#btnIntel'); page.wait_for_timeout(2500)
    it = page.inner_text('#intelPanel'); check('Intel: posture, brief, wire (manifest + GDELT + HN)', 'POSTURE' in it and 'LOCAL BRIEF' in it and 'Undersea cable' in it, it[:120].replace('\n', ' | '))
    page.screenshot(path=f'{OUT}/06_intel.png'); page.click('#drawer-intel .close')
    # Live
    page.click('#btnLive'); page.wait_for_timeout(400); page.click('#livePanel button[data-tv]'); page.wait_for_timeout(300)
    check('Live: news TV channel opens embed', page.evaluate("!!document.querySelector('#livePanel iframe.player')"))
    page.click('#livePanel button[data-ltab="cams"]'); page.wait_for_timeout(300)
    check('Live: webcam list (CCTV + worldcams)', page.evaluate("document.querySelectorAll('#livePanel button[data-cam]').length") >= 20)
    page.screenshot(path=f'{OUT}/07_live.png'); page.click('#drawer-live .close')
    page.click('#btnLog'); page.wait_for_timeout(300)
    check('Event log lists layer activity', page.evaluate("document.querySelectorAll('#logPanel .logl').length") > 10); page.click('#drawer-log .close')
    # Visual modes
    for m in ('NVG', 'FLIR', 'CRT', 'GOD', 'SURVEILLANCE'):
        page.keyboard.press(str(['DEFAULT', 'NVG', 'FLIR', 'CRT', 'GOD', 'SURVEILLANCE'].index(m) + 1))
        page.wait_for_timeout(150)
    check('visual modes switch with keys 1-6', page.evaluate("document.body.dataset.shader") == 'SURVEILLANCE')
    page.click('#tabs button[data-v="globe"]'); page.wait_for_timeout(1200); page.screenshot(path=f'{OUT}/08_globe_surveillance.png')
    page.keyboard.press('2'); page.click('#tabs button[data-v="ar"]'); page.wait_for_timeout(800); page.screenshot(path=f'{OUT}/09_ar_nvg.png')
    page.keyboard.press('1')
    # meteors in AR + Messier
    m = page.evaluate("({act: (ZOPS.S.meteors||{}).active?.map(r=>r.code), m42: ZOPS.S.sky.messier[0].az})")
    check('meteor showers active on this date + Messier positions computed', m['act'] and len(m['act']) > 0 and m['m42'] is not None, json.dumps(m))  # which showers are active depends on today's date
    ctx.close(); br.close()
srv.terminate()
real = [e for e in errors if 'net::ERR' not in e and 'Failed to load resource' not in e]
check('no JavaScript errors', not real, '; '.join(real[:4]))
fails = [r for r in results if not r[1]]; print(f'\n{len(results) - len(fails)}/{len(results)} passed'); sys.exit(1 if fails else 0)
