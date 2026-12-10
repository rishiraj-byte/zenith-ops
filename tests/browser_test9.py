"""v5.1.2 test: god mode must not turn the globe / map orange. Counter-clockwise polygons (the GeoJSON standard order many feeds send) are
read by d3's spherical projection (which wants clockwise) as 'the whole Earth except this shape'; stacked, they tinted everything. Inject 40 of
them into a layer and the GDACS cone map, then sample map pixels far away from every polygon."""
import json, os, socket, subprocess, sys, time, urllib.parse, urllib.request, re, math
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp/zops_shots9'; os.makedirs(OUT, exist_ok=True)
src2 = open(os.path.join(HERE, 'browser_test2.py')).read()
exec(src2[src2.index('def body(path)'):src2.index('with sync_playwright()')].replace('PORT', 'PORT9'), globals())
M1 = os.path.join(HERE, 'mocks'); M2 = os.path.join(HERE, 'mocks2'); PORT9 = 8809
results, errors = [], []
def check(n, c, d=''): results.append((n, bool(c))); print(('PASS ' if c else 'FAIL ') + n + (f'  [{d}]' if d else ''))
srv = subprocess.Popen([sys.executable, '-I', os.path.join(HERE, '..', 'pc', 'zenith_ops.py'), '--no-browser', '--port', str(PORT9)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
import atexit; atexit.register(srv.terminate)
for _ in range(50):
    try: socket.create_connection(('127.0.0.1', PORT9), 0.2).close(); break
    except OSError: time.sleep(0.1)
SAMPLE = """(slot) => { const cv = document.querySelector('#pane' + slot + ' canvas'); const c = cv.getContext('2d'); const W = cv.width, H = cv.height;
  let r = 0, g = 0, b = 0, n = 0; for (let i = 0; i < 400; i++) { const x = Math.floor(W * (0.3 + 0.4 * ((i * 37) % 100) / 100)), y = Math.floor(H * (0.3 + 0.4 * ((i * 53) % 100) / 100));
  const d = c.getImageData(x, y, 1, 1).data; r += d[0]; g += d[1]; b += d[2]; n++; } return [r / n, g / n, b / n]; }"""
with sync_playwright() as p:
    br = p.chromium.launch(); pg = br.new_page(viewport={'width': 1366, 'height': 768})
    pg.on('pageerror', lambda e: errors.append(str(e))); mock(pg)
    pg.add_init_script("localStorage.clear()")
    pg.goto(f'http://127.0.0.1:{PORT9}/'); pg.wait_for_timeout(7000)
    pg.click('#btnGod'); pg.wait_for_timeout(5000)
    before = {s: pg.evaluate(SAMPLE, s) for s in 'AC'}
    # 40 small counter-clockwise squares in the far south Pacific + a counter-clockwise GDACS cone, all orange
    pg.evaluate("""() => { const S = ZOPS.S, items = [];
      for (let i = 0; i < 40; i++) { const lon = -170 + i * 0.5, lat = -60; items.push({ id: 'cw' + i, lat, lon, color: '#ff9f1a', poly: [[lon, lat], [lon + 0.4, lat], [lon + 0.4, lat + 0.4], [lon, lat + 0.4]] }); }
      S.data.layers.forbiddenZones = { items, t: Date.now() }; S.geLayers.forbiddenZones = true;
      S.storm = S.storm || {}; S.storm.gdacsMap = { features: [{ type: 'Feature', properties: { alertlevel: 'Orange' }, geometry: { type: 'Polygon', coordinates: [[[-150, -55], [-145, -55], [-145, -50], [-150, -50], [-150, -55]]] } }] };
      for (const k in ZOPS.panes) if (ZOPS.panes[k] && ZOPS.panes[k].view) ZOPS.panes[k].view.dirty = true; }""")
    pg.wait_for_timeout(3000)
    after = {s: pg.evaluate(SAMPLE, s) for s in 'AC'}
    for s, nm in (('A', 'globe'), ('C', 'flat map')):
        b, a = before[s], after[s]; shift = max(abs(a[i] - b[i]) for i in range(3)); orange = (a[0] - a[2]) - (b[0] - b[2])
        check(f'god mode {nm}: counter-clockwise polygons do not tint the whole view orange', shift < 12 and orange < 10, f'before {[round(x) for x in b]} after {[round(x) for x in a]}')
    pg.screenshot(path=f'{OUT}/v512_god_no_orange.png')
    br.close()
check('no page errors', not errors, '; '.join(errors)[:300])
print(f"\n{sum(1 for _, ok in results if ok)}/{len(results)} passed"); sys.exit(0 if all(ok for _, ok in results) else 1)
