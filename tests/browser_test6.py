"""v5 end-to-end test: every aircraft worldwide (OpenSky snapshot, one call per 30 min), weather fields with the
72-hour slider, hover read-outs, the live events board, novae/supernovae + computed sky events, AR fisheye and 360°
modes, CITY 3D over POST with mirror fallback, seamless reload when panning, nearby cameras, and the rail fitting a
1366×768 screen. All feeds are mocked in their real formats. Usage: python3 -I browser_test6.py [outdir]"""
import json, math, os, socket, subprocess, sys, time, urllib.parse
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp/zops_shots6'; os.makedirs(OUT, exist_ok=True)
src2 = open(os.path.join(HERE, 'browser_test2.py')).read()
exec(src2[src2.index('def body(path)'):src2.index('with sync_playwright()')].replace('PORT', 'PORT6'), globals())
M1 = os.path.join(HERE, 'mocks'); M2 = os.path.join(HERE, 'mocks2')
PORT6 = 8806; results, errors = [], []
def check(name, cond, detail=''):
    results.append((name, bool(cond))); print(('PASS ' if cond else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))
srv = subprocess.Popen([sys.executable, '-I', os.path.join(HERE, '..', 'pc', 'zenith_ops.py'), '--no-browser', '--port', str(PORT6)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
import atexit; atexit.register(srv.terminate)
for _ in range(50):
    try: socket.create_connection(('127.0.0.1', PORT6), 0.2).close(); break
    except OSError: time.sleep(0.1)
LAT, LON = 22.5726, 88.3639
J = lambda d, ct='application/json': {'status': 200, 'body': d if isinstance(d, str) else json.dumps(d), 'headers': {'content-type': ct, 'access-control-allow-origin': '*'}}

# ── OpenSky /states/all (extended=1): 400 aircraft spread over the world
os_hits = []
def opensky(route):
    os_hits.append(time.time()); now = int(time.time()); st = []
    for i in range(400):
        lat, lon = -60 + (i * 37) % 120 + 0.123, -180 + (i * 73) % 360 + 0.456
        st.append([f'{0x700000 + i:06x}', f'TST{i:03d}  ', 'Testland', now - 5, now - 3, lon, lat, 9000 + (i % 7) * 500, False, 230, (i * 17) % 360, 0, None, 9100, None, False, 0, [2, 3, 4, 5, 6, 8][i % 6]])
    st.append(['7fffff', 'GND1', 'Testland', now, now, 88.4, 22.6, None, True, 0, 0, 0, None, None, None, False, 0, 0])
    route.fulfill(**J({'time': now, 'states': st}))

# ── Open-Meteo forecast grid: a deep low (975 hPa) with storm-force gusts and heavy rain near 20°N 88°E
def meteo6(route):
    u = route.request.url
    if 'hourly=wind_speed_10m' not in u: return meteo(route)
    q = urllib.parse.parse_qs(urllib.parse.urlsplit(u).query)
    la = [float(x) for x in q['latitude'][0].split(',')]; lo = [float(x) for x in q['longitude'][0].split(',')]
    t0 = int(time.time()) // 3600 * 3600; times = [time.strftime('%Y-%m-%dT%H:%M', time.gmtime(t0 + i * 3600)) for i in range(72)]
    out = []
    for y, x in zip(la, lo):
        H = {k: [] for k in ('wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'pressure_msl', 'cloud_cover', 'precipitation', 'temperature_2m')}
        for i in range(72):
            cy, cx = 20 + i * 0.05, 88 - i * 0.03; d2 = (y - cy) ** 2 + ((x - cx) * math.cos(math.radians(y))) ** 2
            g = math.exp(-d2 / 40); sp = 4 + 18 * g
            H['wind_speed_10m'].append(round(sp, 1)); H['wind_direction_10m'].append(round((math.degrees(math.atan2(x - cx, y - cy)) + 270) % 360))
            H['wind_gusts_10m'].append(round(sp * 1.5, 1)); H['pressure_msl'].append(round(1012 - 37 * g, 1)); H['cloud_cover'].append(round(95 * math.exp(-d2 / 90)))
            H['precipitation'].append(round(14 * math.exp(-d2 / 15), 1)); H['temperature_2m'].append(round(31 - 0.45 * abs(y - 20), 1))
        H['time'] = times; out.append({'latitude': y, 'longitude': x, 'hourly': H})
    route.fulfill(**J(out if len(out) > 1 else out[0]))

# ── GDELT DOC 2.0 ArtList per category (Events board) — other queries get the v2 mock
def gdelt6(route):
    q = urllib.parse.parse_qs(urllib.parse.urlsplit(route.request.url).query).get('query', [''])[0]
    sd = time.strftime('%Y%m%dT%H%M%SZ', time.gmtime(time.time() - 1800))
    arts = None
    if 'airstrike' in q: arts = [('Airstrike kills dozens in Kyiv suburbs', 'example.org'), ('Ceasefire talks resume as shelling eases', 'example.com')]
    elif 'terror attack' in q: arts = [('Bombing near Karachi market injures 12', 'example.net')]
    elif 'plane crash' in q: arts = [('Train derailment near Kolkata kills 5', 'example.in')]
    elif 'earthquake OR flood' in q: arts = [('Flooding hits Lagos after record rain', 'example.ng')]
    if arts is None: return route.fulfill(**J(open(os.path.join(M1, 'gdelt.json')).read()))
    route.fulfill(**J({'articles': [{'url': f'https://{d}/a{i}', 'title': t, 'seendate': sd, 'domain': d, 'language': 'English'} for i, (t, d) in enumerate(arts)]}))

# ── IAU CBAT RSS: a supernova at your zenith (RA = local sidereal time, Dec = your latitude) + a nova elsewhere
def zenith_desig():
    jd = time.time() / 86400 + 2440587.5; lst = (280.46061837 + 360.98564736629 * (jd - 2451545) + LON) % 360
    h = lst / 15; hh = int(h); mm = int((h - hh) * 60); ss = (h - hh - mm / 60) * 3600
    d = LAT; dd = int(d); dm = int((d - dd) * 60); ds = (d - dd - dm / 60) * 3600
    return f'J{hh:02d}{mm:02d}{int(ss):02d}{int((ss % 1) * 100):02d}+{dd:02d}{dm:02d}{int(ds):02d}{int((ds % 1) * 10)}'
ZD = zenith_desig()
def rss(items): return '<?xml version="1.0"?><rss version="2.0"><channel><title>CBAT test</title>' + ''.join(f'<item><title>{t}</title><link>{l}</link><description>{d}</description><pubDate>{time.strftime("%a, %d %b %Y %H:%M:%S GMT", time.gmtime(time.time() - 7200))}</pubDate></item>' for t, l, d in items) + '</channel></rss>'
CB = {'supernova.xml': rss([(f'PSN {ZD} = SN 2026test in a test galaxy', 'http://www.cbat.eps.harvard.edu/test/sn.html', 'Test supernova report, mag 15.1')]),
      'variable.xml': rss([('PNV J19450648+1822422 nova candidate in Sagitta', 'http://www.cbat.eps.harvard.edu/test/nova.html', 'Test nova, mag 9.8')]),
      'comet.xml': rss([('COMET C/2026 T1 (TEST)', 'http://www.cbat.eps.harvard.edu/test/comet.html', 'Test comet')])}

# ── Overpass: the first mirror is overloaded (504); the second answers POST requests
op_calls = []
def overpass_ok(route):
    r = route.request; data = urllib.parse.parse_qs(r.post_data or '').get('data', [''])[0] if r.method == 'POST' else urllib.parse.parse_qs(urllib.parse.urlsplit(r.url).query).get('data', [''])[0]
    op_calls.append((r.method, r.url.split('/')[2]))
    m = data.split('around:')[1].split(')')[0].split(','); R, la0, lo0 = float(m[0]), float(m[1]), float(m[2])
    els = []
    for i in range(7):
        for j in range(7):
            la, lo = la0 - 0.003 + i * 0.001, lo0 - 0.003 + j * 0.001
            ring = [(la, lo), (la, lo + 0.0004), (la + 0.0003, lo + 0.0004), (la + 0.0003, lo), (la, lo)]
            els.append({'type': 'way', 'id': int(abs(la0 * 1e4)) * 100 + i * 7 + j, 'tags': {'building': 'yes', 'building:levels': str(2 + (i * j) % 12)}, 'geometry': [{'lat': a, 'lon': b} for a, b in ring]})
    els.append({'type': 'way', 'id': 9, 'tags': {'highway': 'primary'}, 'geometry': [{'lat': la0 - 0.004 + t * 0.0008, 'lon': lo0} for t in range(11)]})
    route.fulfill(**J({'version': 0.6, 'elements': els}))
def overpass_busy(route): op_calls.append((route.request.method, route.request.url.split('/')[2])); route.fulfill(status=504, body='Gateway Timeout', headers={'access-control-allow-origin': '*'})

def routes(page):
    mock(page)
    page.route('https://opensky-network.org/api/states/all**', opensky)
    page.route('https://api.open-meteo.com/**', meteo6)
    page.route('https://api.gdeltproject.org/**', gdelt6)
    feed = lambda v: (lambda r: r.fulfill(**J(v, 'application/rss+xml')))  # one-argument handler (Playwright passes (route, request) to two-argument ones)
    for k, v in CB.items(): page.route(f'https://tamkin3.eps.harvard.edu/rss/cbat/{k}', feed(v))
    page.route('https://www.cbat.eps.harvard.edu/unconf/tocp.xml', lambda r: r.fulfill(**J(rss([('TCP J00000000+0000000 unconfirmed test', 'http://www.cbat.eps.harvard.edu/unconf/x.html', 'x')]), 'application/rss+xml')))
    page.route('https://overpass.private.coffee/**', overpass_busy)
    page.route('https://overpass-api.de/**', overpass_ok)
    page.route('https://maps.mail.ru/**', overpass_ok)

def pixels(page, sel):
    return page.evaluate(f"(() => {{ const c = document.querySelector('{sel}'); if (!c) return -1; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 16) if (d[i] > 10) n++; return n; }})()")

with sync_playwright() as p:
    br = p.chromium.launch(args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'])
    ctx = br.new_context(viewport={'width': 1366, 'height': 768}, geolocation={'latitude': LAT, 'longitude': LON, 'accuracy': 15}, permissions=['geolocation', 'camera'])
    page = ctx.new_page()
    page.on('console', lambda m: m.type == 'error' and 'Failed to load resource' not in m.text and errors.append('console: ' + m.text)); page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    routes(page)
    page.add_init_script("if (!sessionStorage.getItem('v6init')) { sessionStorage.setItem('v6init', '1'); localStorage.clear(); localStorage.setItem('zops.settings.v1', JSON.stringify({paneA:'flat', geLayers:{cctv:1}})); }")
    page.goto(f'http://127.0.0.1:{PORT6}/'); page.wait_for_timeout(9000)

    # ── every aircraft worldwide
    snap = page.evaluate("ZOPS.S.data.aircraft.filter(a => a.snap).length"); msg = page.evaluate("ZOPS.S.status.aircraft.msg")
    check('OpenSky snapshot adds aircraft worldwide (ground targets dropped)', snap == 400 and 'OpenSky snapshot' in msg, f'{snap} snapshot aircraft · "{msg}"')
    page.wait_for_timeout(12000); page.reload(); page.wait_for_timeout(10000)
    check('OpenSky asked once per 30 min, also across an app restart (400 credits/day budget)', len(os_hits) == 1 and page.evaluate("ZOPS.S.data.aircraft.filter(a => a.snap).length") == 400, f'{len(os_hits)} OpenSky calls in ~31 s and two app starts')
    page.evaluate("ZOPS.select('aircraft', ZOPS.S.data.aircraft.find(a => a.snap && Math.abs(a.lat - 22.6) > 20).id)"); page.wait_for_timeout(1300)
    card = page.inner_text('#card')
    check('dossier for a far-away snapshot aircraft (no sky position) opens', 'AIRCRAFT' in card and 'OpenSky snapshot' in card, card[:160].replace('\n', ' | '))
    page.evaluate("ZOPS.select(null)")
    rail = page.evaluate("(() => { const r = document.querySelector('#rail'); return [r.scrollHeight, r.clientHeight]; })()")
    check('left rail fits a 1366×768 screen (no scrolling)', rail[0] <= rail[1] + 1, f'scroll {rail[0]} / visible {rail[1]}')
    page.screenshot(path=f'{OUT}/v5_01_flat_all_aircraft.png')

    # ── hover read-out on an aircraft
    pos = page.evaluate("(() => { const v = ZOPS.panes.A.view, h = v.hits.find(x => x.kind === 'aircraft' && x.x > 60 && x.x < v.w - 60 && x.y > 60 && x.y < v.h - 60), r = v.canvas.getBoundingClientRect(); return h ? [r.left + h.x, r.top + h.y] : null; })()")
    if pos:
        page.mouse.move(pos[0] - 30, pos[1] - 30); page.mouse.move(pos[0], pos[1]); page.wait_for_timeout(350)
    tip = page.evaluate("(() => { const t = document.querySelector('#tip'); return t && !t.hidden ? t.innerText : ''; })()")
    check('hover over an aircraft → read-out (type, altitude, speed, source)', pos and 'Aircraft' in tip and 'ft' in tip and 'Source' in tip, tip.replace('\n', ' | ')[:160])

    # ── weather: wind particles, pressure isobars, 72-h slider, severe-weather scan
    page.evaluate("ZOPS.panes.A.view.centerOn(20, 88, 4)"); page.wait_for_timeout(1500)
    page.click('#rail button[data-panel="wx"]'); page.wait_for_timeout(300)
    page.click('#wxPanel button[data-wx="wind"]'); page.wait_for_timeout(4500)
    g = page.evaluate("ZOPS.S.wx.grid && [ZOPS.S.wx.grid.nx, ZOPS.S.wx.grid.ny, ZOPS.S.wx.grid.times.length]")
    check('forecast grid loaded in one Open-Meteo call (12×9 points × 72 h)', g == [12, 9, 72], str(g))
    wp = pixels(page, '#paneA canvas.wx-wind')
    check('animated wind particles drawn', wp > 200, f'{wp} lit samples')
    ahead = page.inner_text('#wxPanel')
    check('"coming up" scan finds the storm (gusts, heavy rain, deep low)', 'Damaging wind gusts' in ahead and 'Heavy rain' in ahead and 'Deep low pressure' in ahead, ahead[ahead.find('Coming up'):][:200].replace('\n', ' | '))
    page.screenshot(path=f'{OUT}/v5_02_wind.png')
    page.click('#wxPanel button[data-wx="pressure"]'); page.wait_for_timeout(1200)
    page.evaluate("(() => { const s = document.querySelector('#wxHour'); s.value = 24; s.dispatchEvent(new Event('input', { bubbles: true })); })()"); page.wait_for_timeout(800)
    check('time slider moves the forecast (+24 h)', page.evaluate("ZOPS.S.wx.hour") == 24 and '+24 h' in page.inner_text('#wxPanel'))
    page.screenshot(path=f'{OUT}/v5_03_pressure_24h.png')
    r = page.evaluate("(() => { const v = ZOPS.panes.A.view, c = v.canvas.getBoundingClientRect(), dr = document.querySelector('.drawer.open')?.getBoundingClientRect().right || 0, x0 = Math.max(120, dr - c.left + 60); for (let y = 120; y < v.h - 80; y += 23) for (let x = x0; x < v.w - 120; x += 31) if (!v.hits.some(h => Math.hypot(h.x - x, h.y - y) < 40)) return [c.left + x, c.top + y]; return [c.left + v.w - 150, c.top + v.h / 2]; })()")
    page.mouse.move(r[0] + 7, r[1] + 7); page.mouse.move(r[0], r[1]); page.wait_for_timeout(350)
    tip = page.evaluate("document.querySelector('#tip').hidden ? '' : document.querySelector('#tip').innerText")
    check('hover over empty map → position + wind, pressure, temperature there', 'Wind' in tip and 'hPa' in tip and '°C' in tip, tip.replace('\n', ' | ')[:180])
    page.click('#wxPanel button[data-wx="clouds"]'); page.wait_for_timeout(900); page.screenshot(path=f'{OUT}/v5_04_clouds.png')
    page.click('#wxPanel button[data-wx="off"]'); page.wait_for_timeout(500)
    page.click('#drawer-wx .close')

    # ── live events board
    for _ in range(30):
        if page.evaluate("(ZOPS.S.data.events || []).filter(e => e.news).length") >= 5: break
        page.wait_for_timeout(1000)
    ev = page.evaluate("ZOPS.S.data.events.filter(e => e.news).map(e => [e.title, e.sev, e.place || '', e.cat])")
    kyiv = next((e for e in ev if 'Kyiv' in e[0]), None)
    check('GDELT news → events with category, severity and a place from the headline', len(ev) >= 5 and kyiv and kyiv[1] == 5 and kyiv[2] == 'Kyiv' and kyiv[3] == 'Conflict', json.dumps(ev)[:220])
    check('alert feeds join the board (quakes, storms)', page.evaluate("ZOPS.S.data.events.some(e => e.cat === 'Quake') && ZOPS.S.data.events.some(e => e.cat === 'Cyclone')"))
    page.click('#rail button[data-panel="events"]'); page.wait_for_timeout(600)
    rows = page.locator('#eventsPanel .li.ev').count()
    page.click('#eventsPanel button[data-evmin="4"]'); page.wait_for_timeout(300)
    hi = page.evaluate("[...document.querySelectorAll('#eventsPanel .li.ev .sevdot')].map(i => i.className)")
    check('severity filter (High and above)', rows > len(hi) > 0 and all(('s4' in c or 's5' in c) for c in hi), f'{rows} rows → {len(hi)}')
    page.wait_for_timeout(600)
    check('news events drawn on the map', page.evaluate("ZOPS.panes.A.view.hits.some(h => h.kind === 'event')"))
    page.locator('#eventsPanel .li.ev', has_text='Kyiv').first.click(); page.wait_for_timeout(700)
    card = page.inner_text('#card')
    check('event dossier: severity, source, guessed place, link', 'SEVERITY 5' in card and 'guessed from the headline' in card and 'Read the report' in card, card[:200].replace('\n', ' | '))
    page.screenshot(path=f'{OUT}/v5_05_events.png')
    page.evaluate("ZOPS.select(null)"); page.click('#drawer-events .close')

    # ── exploding stars + sky events
    tr = page.evaluate("(ZOPS.S.stellar.transients || []).map(t => [t.type, t.hasPos, t.title.slice(0, 30)])")
    check('CBAT reports parsed (supernova, nova, comet, TOCP) with positions from designations', len(tr) == 4 and any(t[0] == 'Supernova' and t[1] for t in tr) and any(t[0] == 'Nova' and t[1] for t in tr), json.dumps(tr))
    page.click('#rail button[data-panel="sky"]'); page.wait_for_timeout(1200)
    sky = page.inner_text('#skyPanel')
    check('Sky drawer: exploding stars + Moon phases / conjunctions ahead', 'EXPLODING' in sky and 'SN 2026test' in sky and 'Moon phase' in sky, sky[sky.find('EXPLODING'):][:180].replace('\n', ' | '))
    page.click('#drawer-sky .close')

    # ── AR: fisheye (whole sky) and 360° modes
    page.evaluate("ZOPS.setView('A', 'ar')"); page.wait_for_timeout(1500)
    page.click('#arModes button[data-arm="fisheye"]'); page.wait_for_timeout(1500)
    fe = page.evaluate("""(() => {
      const S = ZOPS.S, v = ZOPS.arView(), R = v.fish.R, cx = v.fish.cx, cy = v.fish.cy, D = Math.PI / 180, phi = S.observer.lat * D, cam = S.ar.az;
      const alt = (s) => Math.asin(Math.sin(phi) * Math.sin(s.dec * D) + Math.cos(phi) * Math.cos(s.dec * D) * Math.cos((S.lst - s.ra) * D)) / D;
      const want = S.data.stars.list.filter((s) => (s.mag < 3.5 || s.proper) && s.mag <= S.starMag && alt(s) > 1);
      const st = v.hits.filter((h) => h.kind === 'star'); let err = 0;
      for (const h of st) { const s = S.data.stars.list.find((x) => x.id === h.id), r = R * (90 - s.el) / 90, a = (s.az - cam) * D; err = Math.max(err, Math.hypot(h.x - (cx - r * Math.sin(a)), h.y - (cy - r * Math.cos(a)))); }
      const sn = v.hits.find((h) => h.kind === 'transient' && Math.hypot(h.x - cx, h.y - cy) < R * 0.15);
      return { mode: S.ar.mode, stars: st.length, above: want.length, missing: want.filter((s) => !st.some((h) => h.id === s.id)).length, errPx: +err.toFixed(2), sn: !!sn };
    })()""")
    check('fisheye: every star above the horizon at once, at its azimuthal-equidistant place', fe['mode'] == 'fisheye' and fe['above'] > 0 and fe['missing'] == 0 and fe['errPx'] < 1.5, json.dumps(fe))
    check('supernova at the zenith drawn in the dome centre', fe['sn'], json.dumps(fe))
    page.screenshot(path=f'{OUT}/v5_06_ar_fisheye.png')
    page.click('#arModes button[data-arm="pano"]'); page.wait_for_timeout(1500)
    pn = page.evaluate("""(() => {
      const S = ZOPS.S, v = ZOPS.arView(), cam = S.ar.az, st = v.hits.filter((h) => h.kind === 'star'); let err = 0;
      for (const h of st) { const s = S.data.stars.list.find((x) => x.id === h.id), rel = ((s.az - cam + 540) % 360) - 180; err = Math.max(err, Math.abs(h.x - (v.w / 2 + rel * v.w / 360))); }
      return { mode: S.ar.mode, span: v.panoSpan, stars: st.length, errPx: +err.toFixed(2) };
    })()""")
    check('360° view: every azimuth side by side (x = azimuth)', pn['mode'] == 'pano' and pn['span'] == 360 and pn['stars'] >= fe['above'] and pn['errPx'] < 1.5, json.dumps(pn))
    page.screenshot(path=f'{OUT}/v5_07_ar_360.png')
    page.click('#arModes button[data-arm="camera"]'); page.wait_for_timeout(800)
    check('back to the normal camera view', page.evaluate("ZOPS.S.ar.mode") == 'camera')

    # ── CITY 3D: POST, mirror fallback, panning loads the next area seamlessly, nearby cameras
    op_calls.clear()
    page.evaluate("ZOPS.setView('A', 'city')"); page.wait_for_timeout(4500)
    cv = page.evaluate("(() => { const v = ZOPS.panes.A.view; return { b: v.data?.buildings.length || 0, st: v.status, cams: !!document.querySelector('.city-cams') }; })()")
    check('CITY 3D loads buildings even when the first Overpass server is overloaded', cv['b'] == 49 and 'overpass-api.de' in cv['st'], cv['st'][:140])
    check('Overpass queried with POST on every mirror at once (5.3: first valid answer wins)', len({h for m, h in op_calls if m == 'POST'}) >= 3 and ('POST', 'overpass-api.de') in op_calls, str(op_calls))
    check('nearby public cameras strip in CITY 3D', cv['cams'])
    page.screenshot(path=f'{OUT}/v5_08_city.png')
    before = page.evaluate("(() => { const v = ZOPS.panes.A.view; return [v.center.lat, v.center.lon]; })()")
    page.evaluate("(() => { const v = ZOPS.panes.A.view; v.target = [v.radius * 0.8, 0, 0]; v.maybeRecenter(); window.__kept = !!(v.data && v.data.buildings.length); })()")
    page.wait_for_timeout(3500)
    after = page.evaluate("(() => { const v = ZOPS.panes.A.view; return { c: [v.center.lat, v.center.lon], b: v.data?.buildings.length || 0, kept: window.__kept, st: v.status }; })()")
    moved_m = (after['c'][1] - before[1]) * 111320 * math.cos(math.radians(LAT))
    check('panning past the edge loads the next area (old buildings stay until it arrives)', after['kept'] and 300 < moved_m < 500 and after['b'] == 49 and len(op_calls) >= 3, f"moved {moved_m:.0f} m east, {after['b']} buildings, {len(op_calls)} Overpass calls")
    check('no page errors', not errors, '; '.join(errors[:3]))
    br.close()

    # ── phone: AR tool bar with the view modes fits, events panel opens full width
    errors.clear()
    ctx = p.chromium.launch().new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True, geolocation={'latitude': LAT, 'longitude': LON, 'accuracy': 15}, permissions=['geolocation'])
    page = ctx.new_page(); page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    routes(page); page.goto(f'http://127.0.0.1:{PORT6}/')
    page.evaluate("localStorage.clear(); localStorage.setItem('zops.settings.v1', JSON.stringify({paneA:'ar', arMode:'fisheye'}))"); page.reload(); page.wait_for_timeout(6000)
    bb = page.evaluate("(() => { const r = document.querySelector('#arTools').getBoundingClientRect(); return [r.top, r.bottom, r.left, r.right, innerHeight, innerWidth]; })()")
    check('phone: AR tools (Normal · Fisheye · 360° · Camera · Drag · Meteor) fit on screen', bb[0] > 40 and bb[1] < bb[4] - 20 and bb[3] <= bb[5], str(bb))
    dome = page.evaluate("(() => { const v = ZOPS.arView(), t = document.querySelector('#arTools').getBoundingClientRect(), c = v.canvas.getBoundingClientRect(); return [c.top + v.fish.cy - v.fish.R, t.bottom, c.left + v.fish.cx + v.fish.R, c.right]; })()")
    check('phone: the fisheye dome is not covered by the tool bar', dome[0] >= dome[1] and dome[2] <= dome[3] + 1, str([round(x) for x in dome]))
    check('phone: fisheye restored from settings', page.evaluate("ZOPS.S.ar.mode") == 'fisheye')
    page.screenshot(path=f'{OUT}/v5_09_phone_fisheye.png')
    page.click('#rail button[data-panel="events"]'); page.wait_for_timeout(700)
    w = page.evaluate("document.querySelector('#drawer-events').getBoundingClientRect().width")
    check('phone: events panel opens', w > 300, f'{w:.0f} px')
    page.screenshot(path=f'{OUT}/v5_10_phone_events.png')
    check('phone: no page errors', not errors, '; '.join(errors[:3]))
srv.terminate()
n = sum(1 for _, ok in results if ok); print(f'\n{n}/{len(results)} checks passed'); sys.exit(0 if n == len(results) else 1)
