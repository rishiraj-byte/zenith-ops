"""v4 UI test: left rail (GodsEye-style layer tabs), God mode (3 linked views), area search, camera wall with the
new open camera networks, dossier, help — on a desktop and a phone viewport. Usage: python3 -I browser_test4.py [outdir]"""
import json, os, socket, subprocess, sys, time, urllib.parse
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp/zops_shots4'; os.makedirs(OUT, exist_ok=True)
src2 = open(os.path.join(HERE, 'browser_test2.py')).read()
exec(src2[src2.index('def body(path)'):src2.index('with sync_playwright()')].replace('PORT', 'PORT4'), globals())
M1 = os.path.join(HERE, 'mocks'); M2 = os.path.join(HERE, 'mocks2')
PORT4 = 8804; results, errors = [], []
def check(name, cond, detail=''):
    results.append((name, bool(cond))); print(('PASS ' if cond else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))
srv = subprocess.Popen([sys.executable, '-I', os.path.join(HERE, '..', 'pc', 'zenith_ops.py'), '--no-browser', '--port', str(PORT4)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
import atexit; atexit.register(srv.terminate)
for _ in range(50):
    try: socket.create_connection(('127.0.0.1', PORT4), 0.2).close(); break
    except OSError: time.sleep(0.1)
J = lambda d: {'status': 200, 'body': json.dumps(d), 'headers': {'content-type': 'application/json', 'access-control-allow-origin': '*'}}
PLACES = {'kolkata': [{'lat': '22.5726', 'lon': '88.3639', 'name': 'Kolkata', 'display_name': 'Kolkata, West Bengal, India', 'addresstype': 'city', 'boundingbox': ['21.5', '23.6', '87.3', '89.4']}],
          'helsinki': [{'lat': '60.1699', 'lon': '24.9384', 'name': 'Helsinki', 'display_name': 'Helsinki, Uusimaa, Finland', 'addresstype': 'city', 'boundingbox': ['59.9', '60.4', '24.5', '25.3']}],
          'springfield': [{'lat': '39.80', 'lon': '-89.64', 'name': 'Springfield', 'display_name': 'Springfield, Illinois, United States', 'addresstype': 'city', 'boundingbox': ['39.7', '39.9', '-89.8', '-89.5']},
                          {'lat': '42.10', 'lon': '-72.59', 'name': 'Springfield', 'display_name': 'Springfield, Massachusetts, United States', 'addresstype': 'city', 'boundingbox': ['42.0', '42.2', '-72.7', '-72.4']}]}
def nominatim(route):
    q = urllib.parse.parse_qs(urllib.parse.urlparse(route.request.url).query).get('q', [''])[0].lower()
    route.fulfill(**J(PLACES.get(q, [])))
FI = {'type': 'FeatureCollection', 'dataUpdatedTime': '2026-11-23T14:50:36Z', 'features': [
    {'type': 'Feature', 'id': f'C0{i}', 'geometry': {'type': 'Point', 'coordinates': [24.90 + i * 0.02, 60.16 + i * 0.01, 0]},
     'properties': {'id': f'C0{i}', 'name': f'vt{i}_Helsinki_Test', 'collectionStatus': 'GATHERING', 'state': None, 'presets': [{'id': f'C0{i}01', 'inCollection': True}, {'id': f'C0{i}02', 'inCollection': True}]}} for i in range(1, 6)]
    + [{'type': 'Feature', 'id': 'C099', 'geometry': {'type': 'Point', 'coordinates': [25.0, 60.2, 0]}, 'properties': {'id': 'C099', 'name': 'removed', 'collectionStatus': 'REMOVED_PERMANENTLY', 'presets': [{'id': 'C09901', 'inCollection': False}]}}]}
SG = {'items': [{'timestamp': '2026-11-23T20:00:00+08:00', 'cameras': [{'timestamp': '2026-11-23T19:59:30+08:00', 'image': 'https://images.data.gov.sg/api/traffic-images/2026/11/test1.jpg', 'location': {'latitude': 1.29531, 'longitude': 103.871}, 'camera_id': '1001', 'image_metadata': {'height': 240, 'width': 320, 'md5': 'x'}},
                                                                          {'timestamp': '2026-11-23T19:59:30+08:00', 'image': 'https://images.data.gov.sg/api/traffic-images/2026/11/test2.jpg', 'location': {'latitude': 1.4294, 'longitude': 103.769}, 'camera_id': '2701', 'image_metadata': {'height': 240, 'width': 320, 'md5': 'y'}}]}], 'api_info': {'status': 'healthy'}}
PNG = open(os.path.join(M2, 'tile.png'), 'rb').read()
def name_is_phone(page): return page.viewport_size['width'] <= 600

def phone_keys(page):
    """On phones most panel keys sit behind "More": open it first when the key is not on screen."""
    real = page.click
    def click(sel, **k):
        if name_is_phone(page): sel = {'#btnHelp': '#rail button[data-panel="help"]', '#btnLog': '#rail button[data-panel="log"]'}.get(sel, sel)
        if sel.startswith(('#rail', '#btn', '#viewctl')) and page.locator(sel).count() and not page.locator(sel).first.is_visible():
            real('#btnView' if sel in ('#btnGod', '#btnRotate') or sel.startswith('#viewctl') else '#btnMore')
        return real(sel, **k)
    page.click = click

def run(p, name, viewport, mobile):
    br = p.chromium.launch()
    ctx = br.new_context(viewport=viewport, device_scale_factor=1 if not mobile else 2, is_mobile=mobile, has_touch=mobile,
                         geolocation={'latitude': 22.5726, 'longitude': 88.3639, 'accuracy': 15}, permissions=['geolocation'])
    page = ctx.new_page(); phone_keys(page)
    page.on('console', lambda m: m.type == 'error' and errors.append(f'{name} console: ' + m.text)); page.on('pageerror', lambda e: errors.append(f'{name} pageerror: ' + str(e)))
    mock(page)
    page.route('https://nominatim.openstreetmap.org/search**', nominatim)
    page.route('https://tie.digitraffic.fi/api/weathercam/v1/stations', lambda r: r.fulfill(**J(FI)))
    page.route('https://api.data.gov.sg/v1/transport/traffic-images', lambda r: r.fulfill(**J(SG)))
    for pat in ('https://weathercam.digitraffic.fi/**', 'https://images.data.gov.sg/**'): page.route(pat, lambda r: r.fulfill(status=200, body=PNG, headers={'content-type': 'image/png'}))
    page.goto(f'http://127.0.0.1:{PORT4}/')
    page.evaluate("localStorage.clear(); localStorage.setItem('zops.settings.v1', JSON.stringify({paneA:'flat', geLayers:{cctv:1, airports:1}}))")
    page.reload(); page.wait_for_timeout(6000)
    page.screenshot(path=f'{OUT}/{name}_01_start.png')
    # rail + GodsEye-style layer tabs
    check(f'{name}: left rail with 7 layer tabs + tools (incl. Map, Events, Weather)', page.locator('#rail button[data-panel]').count() == 18 and page.locator('#rail button[data-panel="map"]').count() == 1 and page.locator('#rail button[data-panel="events"]').count() == 1 and page.locator('#rail button[data-panel="wx"]').count() == 1 and page.locator('#btnHelp').count() == 1 and page.locator('#bar #btnLog').count() == 1)
    page.click('#rail button[data-panel="cat:air"]'); page.wait_for_timeout(800)
    air = page.inner_text('#catBody')
    check(f'{name}: Air tab lists aircraft/drones/airports with live status', 'Aircraft' in air and 'Drones' in air and 'Airports' in air and ('Active' in air or 'Acquiring' in air), air[:120].replace('\n', ' | '))
    lit = page.evaluate("document.querySelector('#rail button[data-panel=\"cat:air\"]').classList.contains('lit')")
    check(f'{name}: Air lamp lit with a count', lit and page.text_content('#rail button[data-panel="cat:air"] em').strip() != '')
    page.click('#catBody input[data-ge="airspace"]', force=True); page.wait_for_timeout(500)
    check(f'{name}: toggle switch turns a GodsEye layer on', page.evaluate('ZOPS.S.geLayers.airspace') is True)
    page.screenshot(path=f'{OUT}/{name}_02_air_tab.png')
    page.click('#rail button[data-panel="cat:sea"]'); page.wait_for_timeout(400)
    check(f'{name}: tabs switch content (Sea)', 'Ships and ports' in page.inner_text('#catBody') and page.inner_text('#catTitle') == 'Sea')
    page.click('#drawer-cat .close'); page.wait_for_timeout(300)
    # God mode
    page.click('#btnGod'); page.wait_for_timeout(4500)
    g = page.evaluate("({k: ['A','B','C'].map(s => ZOPS.panes[s] && ZOPS.panes[s].kind), all: Object.values(ZOPS.S.geLayers).filter(Boolean).length, sats: ZOPS.S.layers.sats, cls: document.querySelector('#panes').className})")
    check(f'{name}: God mode mounts globe + AR + flat together', g['k'] == ['globe', 'ar', 'flat'] and 'tri' in g['cls'], str(g))
    check(f'{name}: God mode switches every layer on', g['all'] >= 20 and g['sats'], str(g['all']))
    page.screenshot(path=f'{OUT}/{name}_03_god_mode.png')
    for n in (2, 1, 3):
        page.click(f'#viewctl button[data-views="{n}"]'); page.wait_for_timeout(900)
        q = page.evaluate("({god: ZOPS.S.god, n: ['A','B','C'].filter(s => ZOPS.panes[s]).length, vis: [...document.querySelectorAll('.pane')].filter(p => !p.hidden).length, all: Object.values(ZOPS.S.geLayers).filter(Boolean).length})")
        check(f'{name}: God mode in {n} view(s), layers stay on', q['god'] and q['n'] == n and q['vis'] == n and q['all'] >= 20, str(q))
    page.click('#paneC .pane-max'); page.wait_for_timeout(1200)
    check(f'{name}: ⤢ makes a small pane the main view', page.evaluate("ZOPS.panes.A.kind") == 'flat')
    page.click('#btnGod'); page.wait_for_timeout(1500)
    r = page.evaluate("({k: ZOPS.panes.A.kind, c: !!ZOPS.panes.C, cctv: !!ZOPS.S.geLayers.cctv, mil: !!ZOPS.S.geLayers.militaryBases})")
    check(f'{name}: leaving God mode restores views and layers', r['k'] == 'flat' and not r['c'] and r['cctv'] and not r['mil'], str(r))
    # dossier
    ac = page.evaluate("ZOPS.S.data.aircraft[0] && ZOPS.S.data.aircraft[0].id")
    page.evaluate(f"ZOPS.select('aircraft', '{ac}')"); page.wait_for_timeout(1300)
    check(f'{name}: dossier opens with live header', page.locator('#card .card-head .live').count() == 1 and page.locator('#card button[data-act="city"]').count() == 1)
    page.screenshot(path=f'{OUT}/{name}_04_dossier.png')
    page.click('#card button[data-act="close"]'); page.wait_for_timeout(300)
    # area search
    page.click('#btnFind'); page.fill('#areaInput', 'Kolkata'); page.press('#areaInput', 'Enter'); page.wait_for_timeout(2500)
    ar_txt = page.inner_text('#areaResults')
    check(f'{name}: area search lists what is inside Kolkata', 'Kolkata' in ar_txt and 'Aircraft' in ar_txt and page.locator('#areaResults .area-grp').count() >= 2, ar_txt[:160].replace('\n', ' | '))
    v = page.evaluate("({lat: ZOPS.panes.A.view.cLat, lon: ZOPS.panes.A.view.cLon, k: ZOPS.panes.A.view.k})")
    check(f'{name}: map flies to the searched area', abs(v['lat'] - 22.55) < 1.5 and abs(v['lon'] - 88.36) < 1.5 and v['k'] > 8, str(v))
    page.screenshot(path=f'{OUT}/{name}_05_area_search.png')
    page.fill('#areaInput', 'Springfield'); page.press('#areaInput', 'Enter'); page.wait_for_timeout(1200)
    check(f'{name}: several matches → choose one', page.locator('#areaResults .geo-hit').count() == 2)
    page.click('#areaResults .geo-hit >> nth=1'); page.wait_for_timeout(800)
    check(f'{name}: chosen place becomes the area', 'Massachusetts' in page.inner_text('#areaResults'))
    # camera wall (Finland Digitraffic + Singapore LTA + existing networks)
    n = page.evaluate("(ZOPS.S.data.layers.cctv?.items || []).filter(x => /^cctv:(fi|sg)-/.test(x.id)).length")
    check(f'{name}: new open camera networks loaded (5 Finland + 2 Singapore)', n == 7, str(n))
    page.fill('#areaInput', 'Helsinki'); page.press('#areaInput', 'Enter'); page.wait_for_timeout(1500)
    page.click('#btnCams'); page.wait_for_timeout(1500)
    tiles = page.locator('#camsPanel .camtile').count(); fi = page.locator('#camsPanel .camtile[data-id^="cctv:fi-"]').count()
    check(f'{name}: camera wall shows the cameras of the searched area', tiles >= 5 and fi == 5 and 'Helsinki' in page.inner_text('#camsPanel'), f'{tiles} tiles, {fi} Finnish')
    page.screenshot(path=f'{OUT}/{name}_06_cam_wall.png')
    page.click('#camsPanel .camtile[data-id^="cctv:fi-"] >> nth=0'); page.wait_for_timeout(1300)
    card = page.inner_text('#card')
    check(f'{name}: camera opens in the dossier with source + refresh note', 'Fintraffic' in card and 'about every 10 min' in card, card[-200:].replace('\n', ' | '))
    check(f'{name}: picking a camera on a phone closes the panel', not mobile or page.evaluate("!document.querySelector('#drawer-cams').classList.contains('open')"))
    page.click('#card button[data-act="close"]')
    if not mobile: page.click('#drawer-cams .close')
    page.wait_for_timeout(300)
    page.click('#btnHelp'); page.wait_for_timeout(300)
    check(f'{name}: help explains navigation and area search', 'Searching an area' in page.inner_text('#drawer-help') and 'Pan' in page.inner_text('#drawer-help'))
    page.screenshot(path=f'{OUT}/{name}_07_help.png')
    page.click('#drawer-help .close')
    br.close()

with sync_playwright() as p:
    run(p, 'desktop', {'width': 1366, 'height': 768}, False)
    run(p, 'phone', {'width': 390, 'height': 844}, True)
real = [e for e in errors if 'net::ERR' not in e and 'Failed to load resource' not in e]
check('no page errors', not real, '; '.join(real[:4]))
srv.terminate()
n = sum(1 for _, ok in results if ok); print(f'\n{n}/{len(results)} checks passed'); sys.exit(0 if n == len(results) else 1)
