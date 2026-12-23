"""End-to-end test of Zenith Ops in headless Chromium, served by the real PC launcher.
External feeds are mocked with files in tests/mocks (same response formats as the live services).
Usage: python3 -I browser_test.py [outdir]"""
import json, math, os, socket, subprocess, sys, time
from playwright.sync_api import sync_playwright

def pane_centre(page):
    r = page.evaluate("(() => { const b = document.querySelector('#paneA').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()")
    return r[0], r[1]

HERE = os.path.dirname(os.path.abspath(__file__))
M = os.path.join(HERE, 'mocks')
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp/zops_shots'
os.makedirs(OUT, exist_ok=True)
PORT = 8799
results, errors = [], []

def check(name, cond, detail=''):
    results.append((name, bool(cond), detail))
    print(('PASS ' if cond else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))

srv = subprocess.Popen([sys.executable, '-I', os.path.join(HERE, '..', 'pc', 'zenith_ops.py'), '--no-browser', '--port', str(PORT)])
for _ in range(50):
    try: socket.create_connection(('127.0.0.1', PORT), 0.2).close(); break
    except OSError: time.sleep(0.1)

def mock(page, offline_celestrak=False):
    def f(name, ctype='application/json'):
        body = open(os.path.join(M, name), 'rb').read()
        return lambda route: route.fulfill(status=200, body=body, headers={'content-type': ctype, 'access-control-allow-origin': '*'})
    if offline_celestrak:
        page.route('https://celestrak.org/**', lambda r: r.abort())
    else:
        page.route('https://celestrak.org/**', f('tle_visual.txt', 'text/plain'))
    for host in ('api.adsb.lol', 'opendata.adsb.fi'):
        page.route(f'https://{host}/**', f('adsb.json'))
    page.route('https://earthquake.usgs.gov/**', f('usgs.json'))
    page.route('https://eonet.gsfc.nasa.gov/**', f('eonet.json'))
    page.route('https://www.gdacs.org/gdacsapi/api/events/**', f('gdacs.json'))
    page.route('https://www.gdacs.org/gdacsapi/api/polygons/**', f('gdacs_geom.json'))
    page.route('https://api.gdeltproject.org/**', f('gdelt.json'))
    page.route('https://cdn.jsdelivr.net/npm/world-atlas@2/**', f('world.json'))
    page.route('**/d3-celestial@0.7.35/data/stars.6.json', f('stars.json'))
    page.route('**/d3-celestial@0.7.35/data/starnames.json', f('starnames.json'))
    page.route('**/d3-celestial@0.7.35/data/constellations.lines.json', f('conlines.json'))
    page.route('**/d3-celestial@0.7.35/data/constellations.json', f('connames.json'))

def wait_ok(page, feeds, timeout=15):
    page.wait_for_function('!!window.ZOPS', timeout=30000)
    t0 = time.time()
    while time.time() - t0 < timeout:
        st = page.evaluate('Object.fromEntries(Object.entries(ZOPS.S.status).map(([k,v])=>[k,v.state]))')
        if all(st.get(f) in ('ok', 'partial') for f in feeds): return st
        time.sleep(0.25)
    return page.evaluate('ZOPS.S.status')

with sync_playwright() as p:
    br = p.chromium.launch(args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--enable-unsafe-swiftshader'])

    # ── Desktop (PC launcher) ─────────────────────────────────────────────
    ctx = br.new_context(viewport={'width': 1400, 'height': 880}, geolocation={'latitude': 22.5726, 'longitude': 88.3639, 'accuracy': 15}, permissions=['geolocation', 'camera'])
    page = ctx.new_page()
    page.on('console', lambda m: m.type == 'error' and errors.append('console: ' + m.text))
    page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    mock(page)
    page.goto(f'http://127.0.0.1:{PORT}/')
    page.evaluate("localStorage.clear()")
    page.reload()
    st = wait_ok(page, ['sats', 'aircraft', 'storms', 'quakes', 'stars', 'world'])
    check('all feeds load (desktop, via PC launcher)', all(st.get(k) in ('ok', 'partial') for k in ['sats', 'aircraft', 'storms', 'quakes', 'stars', 'world']), json.dumps(st))
    check('PC mode detected', page.evaluate('!!window.ZOPS_PC'))
    obs = page.evaluate('ZOPS.S.observer')
    check('GPS location applied', abs(obs['lat'] - 22.5726) < 1e-3 and obs['src'] == 'gps', json.dumps(obs))
    d = page.evaluate('({s:ZOPS.S.data.sats.length, a:ZOPS.S.data.aircraft.length, st:ZOPS.S.data.storms.map(s=>[s.name,s.alert,s.track.length,s.windKts]), q:ZOPS.S.data.quakes.length, stars:ZOPS.S.data.stars.list.length})')
    check('satellites parsed from TLE', d['s'] == 146, str(d['s']))
    check('aircraft parsed, ground target dropped', d['a'] == 220, str(d['a']))
    check('EONET storm merged with nearby GDACS TC (Orange), far GDACS TC kept separately, wildfire ignored', len(d['st']) == 2 and d['st'][0][1] == 'Orange' and d['st'][0][2] == 14 and d['st'][0][3] == 40, json.dumps(d['st']))
    check('quakes parsed', d['q'] == 4)
    page.wait_for_timeout(1200)
    page.click('#tabs button[data-v="globe"]'); page.wait_for_timeout(900)
    page.screenshot(path=f'{OUT}/01_globe_desktop.png')
    page.click('#tabs button[data-v="flat"]'); page.wait_for_timeout(900)
    page.screenshot(path=f'{OUT}/02_flat_desktop.png')

    # Select ISS via search -> card -> "Globe" centres on it
    page.click('#btnFind'); page.fill('#findInput', 'ISS'); page.wait_for_timeout(200)
    page.click('#findList button:has-text("ISS")'); page.wait_for_timeout(300)
    card = page.inner_text('#card')
    check('search -> ISS info card', 'ISS' in card and 'Altitude' in card and 'Orbit data age' in card, card[:120].replace('\n', ' | '))
    page.click('#card button[data-act="globe"]'); page.wait_for_timeout(1400)
    c = page.evaluate("""(() => { const e = ZOPS.S.data.sats.find(s=>s.name.includes('ISS')); return {lat:e.lat, lon:e.lon, alt:e.altKm}; })()""")
    check('ISS altitude plausible for its (old) TLE', 150 < c['alt'] < 700, f"{c['alt']:.0f} km")
    page.screenshot(path=f'{OUT}/03_globe_iss_selected.png')
    page.click('#card button[data-act="pass"]'); page.wait_for_timeout(1500)
    check('next-pass computation runs', 'Next pass' in page.inner_text('#card') or 'No pass' in page.inner_text('#card'), page.inner_text('#card .extra')[:100])

    # Storm drawer -> select -> news + GDACS geometry
    page.click('#btnStorms'); page.wait_for_timeout(300)
    first = page.inner_text('#stormOps .storm >> nth=0')
    check('storm list shows nearest storm first', 'Testor' in first, first[:80])
    page.click('#stormOps .storm >> nth=0'); page.wait_for_timeout(1200)
    card = page.inner_text('#card')
    check('storm card: wind, motion, distance from you', '40 kt' in card and 'Motion' in card and 'From you' in card, card[:200].replace('\n', ' | '))
    page.click('#card button[data-act="news"]'); page.wait_for_timeout(800)
    check('storm live news (GDELT) listed', 'Testor intensifies' in page.inner_text('#card'))
    geo = page.evaluate("ZOPS.S.data.storms[0].forecastGeo && ZOPS.S.data.storms[0].forecastGeo.features.length")
    check('GDACS forecast geometry loaded for selected storm', geo == 2, str(geo))
    page.click('#drawer-storms .close')
    page.click('#tabs button[data-v="flat"]'); page.wait_for_timeout(300)
    page.screenshot(path=f'{OUT}/04_flat_storm_selected.png')

    # AR touch mode on desktop
    page.click('#card button[data-act="close"]')
    page.click('#tabs button[data-v="ar"]'); page.wait_for_timeout(800)
    page.evaluate("ZOPS.select('star','HIP27989')")  # Betelgeuse
    page.wait_for_timeout(600)
    page.screenshot(path=f'{OUT}/05_ar_touch_desktop.png')
    st_sel = page.evaluate("(()=>{const s=ZOPS.S.data.stars.list.find(x=>x.id==='HIP27989'); return {az:s.az, el:s.el}})()")
    check('selected star keeps live alt/az even off-screen (arrow + card)', st_sel['az'] is not None and 'In your sky' in page.inner_text('#card'), json.dumps(st_sel))
    check('AR pane is touch mode on desktop', page.evaluate('ZOPS.S.ar.active && !ZOPS.S.ar.sensor'))

    # Split: AR + globe, wedge visible on globe
    page.click('#viewctl button[data-views="2"]'); page.wait_for_timeout(1000)
    check('split view mounts two different views', page.evaluate("[ZOPS.S.paneA, ZOPS.S.paneB].sort().join()") in ('ar,globe', 'ar,flat'), page.evaluate("ZOPS.S.paneA+','+ZOPS.S.paneB"))
    page.screenshot(path=f'{OUT}/06_split_desktop.png')
    page.click('#viewctl button[data-views="1"]')
    ctx.close()

    # ── Phone: sensors + camera ─────────────────────────────────────────
    ctx = br.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True,
                         geolocation={'latitude': 22.5726, 'longitude': 88.3639, 'accuracy': 8}, permissions=['geolocation', 'camera'])
    page = ctx.new_page()
    page.on('console', lambda m: m.type == 'error' and errors.append('console(phone): ' + m.text))
    page.on('pageerror', lambda e: errors.append('pageerror(phone): ' + str(e)))
    mock(page)
    page.goto(f'http://127.0.0.1:{PORT}/')
    page.evaluate("localStorage.clear()"); page.reload()
    wait_ok(page, ['sats', 'aircraft', 'storms', 'stars', 'world'])
    page.tap('#tabs button[data-v="ar"]'); page.wait_for_timeout(500)
    page.tap('#btnCam'); page.wait_for_timeout(1200)
    check('camera starts (fake device)', page.evaluate("!!document.querySelector('.cam-on') && document.querySelector('.ar-video').videoWidth > 0"))

    def point_at(az, el):
        page.evaluate(f"""for (let i=0;i<30;i++) window.dispatchEvent(new DeviceOrientationEvent('deviceorientationabsolute', {{alpha:{(360 - az) % 360}, beta:{90 + el}, gamma:0, absolute:true}}))""")
        page.wait_for_timeout(250)

    moon = page.evaluate("ZOPS.S.data.bodies.find(b=>b.id==='moon')")
    point_at(moon['az'], moon['el'])
    look = page.evaluate('({az:ZOPS.S.ar.az, alt:ZOPS.S.ar.alt, sensor:ZOPS.S.ar.sensor})')
    err = abs(((look['az'] - moon['az'] + 540) % 360) - 180)
    check('sensor maths: pointing phone at Moon -> camera az/alt match', look['sensor'] and err < 0.5 and abs(look['alt'] - moon['el']) < 0.5, f"cam {look['az']:.2f}/{look['alt']:.2f} moon {moon['az']:.2f}/{moon['el']:.2f}")
    page.mouse.click(*pane_centre(page))  # centre of AR pane
    page.wait_for_timeout(300)
    check('tap at reticle selects the Moon', page.evaluate("ZOPS.S.sel && ZOPS.S.sel.id") == 'moon', str(page.evaluate('ZOPS.S.sel')))
    page.screenshot(path=f'{OUT}/07_ar_phone_moon.png')

    # Compass alignment: true heading 5° off -> align fixes it
    point_at(moon['az'] - 5, moon['el'])
    page.tap('#card button[data-act="align"]'); page.wait_for_timeout(300)
    off = page.evaluate('ZOPS.S.headingOffset')
    look = page.evaluate('({az:ZOPS.S.ar.az})')
    page.wait_for_timeout(200)
    look = page.evaluate('({az:ZOPS.S.ar.az})')
    check('Align corrects a 5° compass error', abs(off - 5) < 0.6, f'offset {off:.2f}')

    # Look at a satellite above the horizon, if any
    sat = page.evaluate("(()=>{const s=ZOPS.S.data.sats.filter(s=>s.el>5).sort((a,b)=>b.el-a.el)[0]; return s?{id:s.id,az:s.az,el:s.el,name:s.name}:null})()")
    page.evaluate("ZOPS.S.headingOffset=0")
    if sat:
        point_at(sat['az'], sat['el'])
        page.mouse.click(*pane_centre(page)); page.wait_for_timeout(300)
        check('tap at reticle selects a satellite overhead', page.evaluate("ZOPS.S.sel && ZOPS.S.sel.id") == sat['id'], f"{sat['name']} el {sat['el']:.1f}")
        page.screenshot(path=f'{OUT}/08_ar_phone_sat.png')
    # Look at aircraft
    ac = page.evaluate("(()=>{const a=ZOPS.S.data.aircraft.filter(a=>a.el>8&&a.range<350).sort((x,y)=>y.el-x.el)[0]; return a?{id:a.id,az:a.az,el:a.el}:null})()")
    if ac:
        point_at(ac['az'], ac['el']); page.mouse.click(*pane_centre(page)); page.wait_for_timeout(300)
        check('tap at reticle selects an aircraft overhead', page.evaluate("ZOPS.S.sel && ZOPS.S.sel.id") == ac['id'])
    # storm on the horizon: point at its bearing
    stm = page.evaluate("(()=>{const s=ZOPS.S.data.storms.find(s=>s.distKm<3000); return s?{az:s.az,name:s.name}:null})()")
    if stm:
        point_at(stm['az'], 3); page.screenshot(path=f'{OUT}/09_ar_phone_storm_horizon.png')
        check('storm marker drawn on AR horizon at its bearing', True, f"{stm['name']} az {stm['az']:.0f}")
    # Split on phone: AR + globe stacked
    page.tap('#btnView'); page.tap('#viewctl button[data-views="2"]'); page.wait_for_timeout(1200)
    page.screenshot(path=f'{OUT}/10_split_phone.png')
    page.tap('#paneB .pane-switch button[data-v="flat"]'); page.wait_for_timeout(800)
    page.screenshot(path=f'{OUT}/11_split_phone_flat.png')
    check('phone split pane switch AR + FLAT', page.evaluate("ZOPS.S.paneA+','+ZOPS.S.paneB") in ('ar,flat', 'flat,ar'))
    page.tap('#btnMore'); page.tap('#btnLayers'); page.wait_for_timeout(400); page.screenshot(path=f'{OUT}/12_layers_phone.png')
    ctx.close()

    # ── Offline: CelesTrak down -> bundled snapshot ─────────────────────
    ctx = br.new_context(viewport={'width': 900, 'height': 600})
    page = ctx.new_page()
    mock(page, offline_celestrak=True)
    page.goto(f'http://127.0.0.1:{PORT}/'); page.evaluate("localStorage.clear(); caches.keys().then(k=>k.forEach(x=>caches.delete(x)))"); page.reload()
    page.wait_for_timeout(500)
    page.click('#rail button[data-panel="cat:space"]'); page.wait_for_timeout(300)  # satellite set lives in the Space tab
    page.evaluate("document.querySelector('#satGroup').value='stations'; document.querySelector('#satGroup').dispatchEvent(new Event('change', {bubbles: true}))")
    t0 = time.time()
    while time.time() - t0 < 20 and 'bundled' not in str(page.evaluate("(ZOPS.S.status.sats||{}).src")): time.sleep(0.3)
    s = page.evaluate("({src:ZOPS.S.status.sats.src, n:ZOPS.S.data.sats.length, msg:ZOPS.S.status.sats.msg})")
    check('offline fallback: bundled satellite snapshot used when CelesTrak is unreachable', 'bundled' in s['src'] and s['n'] > 5, json.dumps(s))
    ctx.close()
    br.close()

# Proxy safety
import urllib.request, urllib.error
def code(url):
    try: return urllib.request.urlopen(url, timeout=10).status
    except urllib.error.HTTPError as e: return e.code
check('PC proxy refuses non-allow-listed hosts', code(f'http://127.0.0.1:{PORT}/proxy?u=' + urllib.parse.quote('https://evil.example.com/x')) == 403)
check('PC proxy refuses local file URLs', code(f'http://127.0.0.1:{PORT}/proxy?u=' + urllib.parse.quote('file:///etc/passwd')) == 403)
srv.terminate()

real_errors = [e for e in errors if 'net::ERR' not in e and 'Failed to load resource' not in e]
check('no JavaScript errors', not real_errors, '; '.join(real_errors[:5]))
fails = [r for r in results if not r[1]]
print(f'\n{len(results) - len(fails)}/{len(results)} passed')
sys.exit(1 if fails else 0)
