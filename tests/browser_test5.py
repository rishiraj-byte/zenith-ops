"""v4.1 fixes: ADS-B queries ≤ 250 NM around the map centre and ≤ 1 request/s per provider, camera wall falls back to the
nearest cameras, render budget keeps the main thread free under a heavy layer, diagnostics. Usage: python3 -I browser_test5.py"""
import json, os, socket, subprocess, sys, time, urllib.parse
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__))
src2 = open(os.path.join(HERE, 'browser_test2.py')).read()
exec(src2[src2.index('def body(path)'):src2.index('with sync_playwright()')].replace('PORT', 'PORT5'), globals())
M1 = os.path.join(HERE, 'mocks'); M2 = os.path.join(HERE, 'mocks2')
PORT5 = 8805; results, errors = [], []
def check(name, cond, detail=''):
    results.append((name, bool(cond))); print(('PASS ' if cond else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))
srv = subprocess.Popen([sys.executable, '-I', os.path.join(HERE, '..', 'pc', 'zenith_ops.py'), '--no-browser', '--port', str(PORT5)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
import atexit; atexit.register(srv.terminate)
for _ in range(50):
    try: socket.create_connection(('127.0.0.1', PORT5), 0.2).close(); break
    except OSError: time.sleep(0.1)
AC = json.load(open(os.path.join(M2, 'empty_ac.json'))) if os.path.exists(os.path.join(M2, 'empty_ac.json')) else {'ac': [], 'now': 0}
hits = []
def adsb(route):
    u = route.request.url; hits.append((time.time(), u))
    route.fulfill(status=200, body=json.dumps({'ac': [], 'now': int(time.time() * 1000), 'msg': 'No error', 'total': 0}), headers={'content-type': 'application/json', 'access-control-allow-origin': '*'})
J = lambda d: {'status': 200, 'body': json.dumps(d), 'headers': {'content-type': 'application/json', 'access-control-allow-origin': '*'}}
with sync_playwright() as p:
    br = p.chromium.launch(); ctx = br.new_context(viewport={'width': 1366, 'height': 768}, geolocation={'latitude': 22.5726, 'longitude': 88.3639, 'accuracy': 15}, permissions=['geolocation'])
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append(str(e))); reqs = []; page.on('request', lambda r: reqs.append(r.url))
    mock(page)
    page.route('https://api.adsb.lol/**', adsb); page.route('https://opendata.adsb.fi/**', adsb)
    page.route('https://nominatim.openstreetmap.org/search**', lambda r: r.fulfill(**J([{'lat': '60.1699', 'lon': '24.9384', 'name': 'Helsinki', 'display_name': 'Helsinki, Finland', 'boundingbox': ['59.9', '60.4', '24.5', '25.3']}] if 'helsinki' in r.request.url.lower() else [{'lat': '22.5726', 'lon': '88.3639', 'name': 'Kolkata', 'display_name': 'Kolkata, India', 'boundingbox': ['22.45', '22.64', '88.24', '88.47']}])))
    page.goto(f'http://127.0.0.1:{PORT5}/')
    page.evaluate("localStorage.clear(); localStorage.setItem('zops.settings.v1', JSON.stringify({paneA:'flat', geLayers:{cctv:1}}))")
    hits.clear(); page.reload(); page.wait_for_timeout(9000)
    pts = [u for _, u in hits if '/dist/' in u]
    radii = [float(u.rstrip('/').split('/')[-1]) for u in pts]
    check('ADS-B point queries never exceed the 250 NM limit', pts and max(radii) <= 250, f'{len(pts)} point queries, radii {sorted(set(radii))}')
    check('no more world query at 0°,0°', not any('/lat/0/lon/0/' in u or '/lat/0.000/lon/0.000/' in u for u in pts))
    check('airplanes.live (HTTP 403 since 2026) is no longer called', not any('airplanes.live' in u for u in reqs), f'{len(reqs)} requests seen')
    for host in ('api.adsb.lol', 'opendata.adsb.fi'):
        hh = [t for t, u in hits if host in u]; gaps = [b - a for a, b in zip(hh, hh[1:])]
        check(f'{host} gets at most ~1 request per second', len(hh) < 2 or min(gaps) >= 1.0, f'{len(hh)} requests, min gap {min(gaps) if gaps else 0:.2f} s')
    check('worldwide military + emergency extras fetched on the map', any(u.endswith('/v2/mil') for _, u in hits) and any('/sqk/7700' in u for _, u in hits))
    # fly the map to Helsinki → traffic is fetched around the new map centre
    page.click('#btnFind'); page.fill('#areaInput', 'Helsinki'); page.press('#areaInput', 'Enter'); page.wait_for_timeout(9000)
    near = [u for _, u in hits if '/dist/' in u and abs(float(u.split('/lat/')[1].split('/')[0]) - 60.15) < 2 and abs(float(u.split('/lon/')[1].split('/')[0]) - 24.9) < 3]
    st = page.evaluate("ZOPS.S.status.aircraft.msg")
    check('aircraft follow the map centre after searching an area', len(near) >= 1 and 'map centre' in st, f'{len(near)} queries near Helsinki · "{st}"')
    # camera wall: Kolkata has no public cameras → nearest cameras anywhere, with distance
    page.fill('#areaInput', 'Kolkata'); page.press('#areaInput', 'Enter'); page.wait_for_timeout(1500)
    page.click('#btnCams'); page.wait_for_timeout(1200)
    txt = page.inner_text('#camsPanel'); tiles = page.locator('#camsPanel .camtile').count()
    check('empty area → nearest cameras with distance instead of a blank wall', 'No public cameras inside Kolkata' in txt and tiles > 0 and ' km' in txt, f'{tiles} tiles')
    page.click('#drawer-cams .close')
    # render budget: a 60,000-point layer kept constantly dirty must not hog the main thread
    page.evaluate("""(() => {
      const items = []; for (let i = 0; i < 60000; i++) { const lat = -30 + Math.random() * 60, lon = -40 + Math.random() * 80; items.push({ kind: 'ge', layer: 'fireHotspots', id: 'fire:' + i, name: 'x', lat, lon, color: '#f60' }); }
      ZOPS.S.data.layers.fireHotspots = { items }; ZOPS.S.geLayers.fireHotspots = true;
      const v = ZOPS.panes.A.view; v.cLat = 0; v.cLon = 0; v.k = 5; v.dirty = true;
      window.__draws = []; const orig = v.draw.bind(v); v.draw = () => { const t = performance.now(); orig(); window.__draws.push(performance.now() - t); };
      window.__dirtier = setInterval(() => { v.dirty = true; }, 5);
    })()""")
    page.wait_for_timeout(500); page.evaluate("window.__draws = []"); page.wait_for_timeout(4000)
    d = page.evaluate("({n: __draws.length, ms: __draws.reduce((a, b) => a + b, 0)})"); page.evaluate("clearInterval(window.__dirtier)")
    duty = d['ms'] / 4000
    check('render budget: heavy map uses ≤ ~40% of the main thread', d['n'] > 3 and duty <= 0.42, f"{d['n']} frames, {d['ms'] / max(1, d['n']):.0f} ms each, duty {duty:.0%}")
    page.click('#btnLayers'); page.wait_for_timeout(2500)
    dg = page.inner_text('#diag')
    check('Setup → Diagnostics shows views, feeds and errors', 'Zenith Ops 5.1' in dg and 'assistant auto' in dg and 'ms/frame' in dg and 'Feeds:' in dg and 'OpenSky snapshot' in dg)
    check('no page errors', not errors, '; '.join(errors[:3]))
    br.close()
srv.terminate()
n = sum(1 for _, ok in results if ok); print(f'\n{n}/{len(results)} checks passed'); sys.exit(0 if n == len(results) else 1)
