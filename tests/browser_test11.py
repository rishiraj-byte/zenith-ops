"""5.4 test: online updates (signed manifest, checksums, rollback), Setup filter and view settings, views, rotation, map edges.
GitHub is replaced by a local mock; a throw-away RSA key stands in for the real one (its public half is swapped into boot.js).
Usage: python3 browser_test11.py [outdir]"""
import base64, hashlib, json, os, re, socket, subprocess, sys, time, urllib.parse, urllib.request, atexit
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp/zops_shots11'; os.makedirs(OUT, exist_ok=True)
src2 = open(os.path.join(HERE, 'browser_test2.py')).read(); PORT11 = 8811
M1 = os.path.join(HERE, 'mocks'); M2 = os.path.join(HERE, 'mocks2'); WWW = os.path.join(HERE, '..', 'www')
exec(src2[src2.index('def body(path)'):src2.index('with sync_playwright()')].replace('PORT', 'PORT11'), globals())
results, errors = [], []
def check(n, c, d=''): results.append((n, bool(c))); print(('PASS ' if c else 'FAIL ') + n + (f'  [{d}]' if d else ''))
srv = subprocess.Popen([sys.executable, '-I', os.path.join(HERE, '..', 'pc', 'zenith_ops.py'), '--no-browser', '--port', str(PORT11)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); atexit.register(srv.terminate)
for _ in range(50):
    try: socket.create_connection(('127.0.0.1', PORT11), 0.2).close(); break
    except OSError: time.sleep(0.1)
key, evil = (rsa.generate_private_key(public_exponent=65537, key_size=2048) for _ in range(2))
pub = base64.b64encode(key.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)).decode()
BOOT = re.sub(r"PUB = '[^']+'", f"PUB = '{pub}'", open(os.path.join(WWW, 'boot.js')).read())
rd = lambda f: open(os.path.join(WWW, f), 'rb').read()
INST = json.loads(rd('version.json')); HAVE = INST['code']
def release(ver, code, change, by=key):
    files = {f: dict(x) for f, x in INST['files'].items()}
    for f, b in change.items(): files[f] = {'h': hashlib.sha256(b).hexdigest(), 's': len(b)}
    p = json.dumps({'app': 'zenith-ops', 'version': ver, 'code': code, 'minBoot': 1, 'ref': hashlib.sha1(ver.encode()).hexdigest(), 'notes': ['Test note'], 'files': files}, separators=(',', ':'))
    return json.dumps({'payload': p, 'sig': base64.b64encode(by.sign(p.encode(), padding.PKCS1v15(), hashes.SHA256())).decode()})
net = {'feed': '', 'files': {}, 'got': []}
def github(r):
    u = r.request.url; h = {'access-control-allow-origin': '*'}
    if u.endswith('/main/update/latest.json'): return r.fulfill(status=200, body=net['feed'], headers=h)
    m = re.match(r'https://raw\.githubusercontent\.com/rishiraj-byte/zenith-ops/[0-9a-f]{40}/www/(.+)$', u)
    if not m: return r.fallback()
    net['got'].append(m.group(1)); b = net['files'].get(m.group(1)); return r.fulfill(status=200 if b is not None else 404, body=b or b'', headers=h)
def open_page(ctx):
    pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e))); mock(pg)
    pg.route('https://raw.githubusercontent.com/rishiraj-byte/zenith-ops/**', github)
    pg.route('**/boot.js', lambda r: r.fulfill(status=200, body=BOOT, headers={'content-type': 'application/javascript'}))
    pg.goto(f'http://127.0.0.1:{PORT11}/'); pg.wait_for_function('!!window.ZOPS', timeout=30000); return pg
def restart(pg): pg.reload(); pg.wait_for_function('!!window.ZOPS', timeout=60000); pg.wait_for_timeout(500)
ver = lambda pg: pg.evaluate('[ZOPS_BOOT.version, ZOPS_BOOT.code, ZOPS_BOOT.source]')
def look(pg):
    pg.evaluate("document.querySelector('#updPanel [data-upd=check]').click()")
    pg.wait_for_function("!/Checking|Downloading/.test(document.querySelector('#updPanel').textContent)", timeout=30000); return pg.text_content('#updPanel')

with sync_playwright() as p:
    br = p.chromium.launch(); ctx = br.new_context(viewport={'width': 1366, 'height': 768}); pg = open_page(ctx)
    check('starts the installed version', ver(pg) == [INST['version'], HAVE, 'bundled'], str(ver(pg)))
    net['feed'] = release(INST['version'], HAVE, {}); check('same version online → nothing to do', 'newest version' in look(pg))
    # a good update: new code, page, style and data file; only changed files are fetched
    js = rd('app.js') + b'\n;window.__NEW=1;'; html = rd('index.html').replace(b'</main>', b'<i id="fromUpdate" hidden></i></main>'); css = rd('style.css') + b'\n#fromUpdate{color:rgb(1,2,3)}'; data = b'{"updated":true}'
    good = {'app.js': js, 'index.html': html, 'style.css': css, 'manifests/intel-wire.json': data}
    net['files'] = good
    net['feed'] = release('9.0.1', HAVE + 1, good, evil); t = look(pg); check('manifest signed by someone else → refused, nothing downloaded', 'signature is not valid' in t and not net['got'], t[:120])
    net['feed'] = release('9.0.1', HAVE + 1, good); net['files'] = {**good, 'app.js': js + b'//tampered'}; t = look(pg); check('file that does not match its checksum → refused', 'does not match its checksum' in t and not pg.evaluate('!!ZOPS_BOOT.read().active'), t[:140])
    net['files'] = good; net['got'].clear(); t = look(pg)
    check('good update downloads, only the changed files', '9.0.1 is downloaded' in t and set(net['got']) <= set(good) and 'app.js' in net['got'], str(net['got']))
    check('banner offers Restart now', pg.is_visible('#updBar') and '9.0.1' in pg.inner_text('#updBar')); check('nothing changes until the restart', ver(pg)[1] == HAVE)
    pg.screenshot(path=f'{OUT}/v54_update_ready.png')
    pg.click('#updBar [data-upd=restart]'); pg.wait_for_function('window.ZOPS_BOOT && ZOPS_BOOT.source === "online" && !!window.ZOPS', timeout=60000); pg.wait_for_timeout(5000)
    r = pg.evaluate("""(async () => ({ v: [ZOPS_BOOT.version, ZOPS_BOOT.code], js: window.__NEW, html: !!document.querySelector('#fromUpdate'), css: getComputedStyle(document.querySelector('#fromUpdate')).color, data: await (await fetch('manifests/intel-wire.json')).json(), ok: ZOPS_BOOT.read().active.ok, pc: window.ZOPS_PC, sat: (await (await fetch('data/satellite-active.json')).text()).length > 1e6 }))()""")
    check('after the restart the new code, page, style and data run; unchanged files come from the installer', r == {'v': ['9.0.1', HAVE + 1], 'js': 1, 'html': True, 'css': 'rgb(1, 2, 3)', 'data': {'updated': True}, 'ok': True, 'pc': True, 'sat': True}, str(r))
    net['feed'] = release('9.0.0', HAVE, good); check('an older version online is never installed', 'newest version' in look(pg) and ver(pg)[1] == HAVE + 1)
    # a broken update: crashes at start → previous version comes back and the bad one is skipped
    bad = {'app.js': b'throw new Error("broken release");'}; net['files'] = {**good, **bad}; net['feed'] = release('9.0.2', HAVE + 2, {**good, **bad}); look(pg); pg.evaluate('location.reload()'); pg.wait_for_timeout(1500)
    pg.wait_for_function('!!window.ZOPS', timeout=60000); pg.wait_for_timeout(500)
    check('a version that does not start → back to the previous one by itself', ver(pg) == ['9.0.1', HAVE + 1, 'online'], str(ver(pg))); errors[:] = [e for e in errors if 'broken release' not in e]
    t = look(pg); check('the broken version is not offered again', 'did not start on this device' in t, t[:160])
    # damaged download
    pg.evaluate("(async () => { const c = await caches.open(ZOPS_BOOT.CACHE); const h = JSON.parse(ZOPS_BOOT.read().active.payload).files['app.js'].h; await c.put(ZOPS_BOOT.cacheKey(h), new Response('window.EVIL=1')); })()"); restart(pg)
    check('a damaged stored file is never run → installed version starts', ver(pg)[2] == 'bundled' and pg.evaluate('window.EVIL') is None, str(ver(pg)))
    ctx.close()

    # ── Setup filter + view settings
    ctx = br.new_context(viewport={'width': 1366, 'height': 768}); pg = open_page(ctx); pg.wait_for_timeout(2500)
    pg.click('#btnLayers'); pg.wait_for_timeout(300)
    pg.fill('#setFilter', 'bright'); vis = pg.evaluate("[...document.querySelectorAll('#drawer-layers section:not([hidden]) .vrow')].filter(e => e.offsetParent).map(e => e.dataset.find)")
    check('Setup filter "bright" leaves only the brightness setting', vis == ['Map brightness'], str(vis))
    pg.fill('#setFilter', 'zzz'); check('no match → says so', pg.is_visible('#setNone'))
    pg.fill('#setFilter', ''); pg.click('#setTabs [data-sec=loc]'); check('section chips filter too', pg.is_visible('#inLat') and not pg.is_visible('#viewOpts')); pg.click('#setTabs [data-sec=all]')
    box = lambda: pg.evaluate("(() => { const a = document.querySelector('#panes').getBoundingClientRect(), d = document.querySelector('.drawer.open').getBoundingClientRect(); return [a.left, d.right]; })()")
    check('the map moves aside for an open panel (nothing hidden behind it)', box()[0] >= box()[1] - 1, str(box()))
    pg.click('[data-vk=accent][data-vv=red]'); check('accent colour changes the interface', pg.evaluate("getComputedStyle(document.querySelector('#viewOpts button.on')).color") == 'rgb(255, 92, 92)')
    TILE = open(os.path.join(M2, 'tile.png'), 'rb').read()
    from io import BytesIO
    try:
        from PIL import Image; b_ = BytesIO(); Image.new('RGB', (256, 256), (255, 0, 255)).save(b_, 'PNG'); TILE = b_.getvalue()
    except ImportError: pass
    pg.unroute('https://server.arcgisonline.com/**'); pg.route('https://server.arcgisonline.com/**', lambda r: r.fulfill(status=404) if 'Reference' in r.request.url else r.fulfill(status=200, body=TILE, headers={'content-type': 'image/png', 'access-control-allow-origin': '*'}))
    pg.evaluate("ZOPS.setView('A', 'flat')"); pg.wait_for_timeout(1500)
    lum = "(() => { const v = ZOPS.panes.A.view; v.draw(); const d = v.ctx.getImageData(0, 0, v.canvas.width, v.canvas.height).data; let s = 0; for (let i = 0; i < d.length; i += 40) s += d[i] + d[i+1] + d[i+2]; return s / (d.length / 40); })()"
    a = pg.evaluate("ZOPS.S.view.bright = 1; " + lum); b = pg.evaluate("ZOPS.S.view.bright = 0.4; " + lum); check('map brightness darkens the map', b < a * 0.75, f'{a:.0f} → {b:.0f}')
    g0 = pg.evaluate("ZOPS.S.view.bright = 1; ZOPS.S.view.grid = false; " + lum); g1 = pg.evaluate("ZOPS.S.view.grid = true; " + lum); check('grid switch draws the grid', g1 != g0)
    for k, sel in (('hud', '#paneA .hud'), ('bar', '#bar'), ('railText', '#btnFind span')):
        v0 = pg.is_visible(sel); pg.evaluate(f"document.querySelector('#viewOpts input[data-vk={k}]').click()"); check(f'switch "{k}" hides it', v0 and not pg.is_visible(sel))
    pg.evaluate("document.querySelector('[data-vk=panel][data-vv=\"1.3\"]').click()"); check('panel text size', pg.evaluate("getComputedStyle(document.querySelector('#drawer-layers > section')).zoom") == '1.3')
    pg.reload(); pg.wait_for_function('!!window.ZOPS'); st = pg.evaluate('ZOPS.S.view'); check('view settings survive a restart', st['accent'] == 'red' and st['panel'] == 1.3 and not st['bar'], json.dumps(st))
    pg.evaluate("document.querySelector('[data-vreset]').click()"); check('reset brings the defaults back', pg.evaluate("ZOPS.S.view.accent + ZOPS.S.view.panel") == 'blue1')
    pg.evaluate("ZOPS.S.view.spin = true; ZOPS.setView('A', 'globe'); window.__r = ZOPS.panes.A.view.rot[0]"); pg.wait_for_timeout(6500); check('"globe turns by itself" turns it', abs(pg.evaluate("ZOPS.panes.A.view.rot[0] - window.__r")) > 1); pg.evaluate("ZOPS.S.view.spin = false")

    # ── maps reach every edge: magenta tiles, then count the pixels the map did not cover
    COVER = """async ([kind, lat, lon, k]) => { const S = ZOPS.S; S.view.bright = 1; for (const x in S.layers) S.layers[x] = false; for (const x in S.geLayers) S.geLayers[x] = false; S.base = 'streets'; ZOPS.setView('A', kind); const v = ZOPS.panes.A.view; v.anim = null;
      if (kind === 'globe') v.rot = [-lon, -lat]; else { v.cLon = lon; v.cLat = lat; } v.k = k; v.draw(); await new Promise(r => setTimeout(r, 900)); v.fast = false; v.draw();
      const W = v.canvas.width, H = v.canvas.height, d = v.ctx.getImageData(0, 0, W, H).data, R = v.unit() * v.k * v.dpr; let hole = 0, n = 0;
      for (let y = 40 * v.dpr; y < H - 40 * v.dpr; y += 2) for (let x = 0; x < W; x += 2) { if (kind === 'globe') { if (Math.hypot(x - W / 2, y - H / 2) > R - 3) continue; const q = v.projection().invert([x / v.dpr, y / v.dpr]); if (!q || Math.abs(q[1]) > 84.5) continue; } const i = (Math.floor(y) * W + Math.floor(x)) * 4; n++; if (!(d[i] > 180 && d[i + 1] < 90 && d[i + 2] > 180)) hole++; } return [hole, n]; }"""
    def cover(q, name, cases):
        w = []
        for c in cases: h, n = q.evaluate(COVER, c); w.append((round(100 * h / n, 2), c))
        worst = max(w); check(name, worst[0] < 1.0, f'worst uncovered {worst[0]}% at {worst[1]}')
    G = [['globe', 20, 79, 1], ['globe', 60, 179, 1.6], ['globe', 75, 20, 2], ['globe', 0, -179, 3], ['globe', -60, 0, 1.5], ['globe', 65, 170, 5], ['globe', 80, 40, 9]]
    F = [['flat', 0, 0, 1], ['flat', 0, 79, 1], ['flat', 40, 179, 1.6], ['flat', 0, -178, 3], ['flat', 60, 175, 8]]
    cover(pg, 'globe: map covers the whole ball at every angle, poles and date line included', G); cover(pg, 'flat map: no blank parts across the date line', F); ctx.close()
    ph = br.new_context(viewport={'width': 412, 'height': 892}, is_mobile=True, has_touch=True, device_scale_factor=2); ph.add_init_script("window.ZNative = { orient: (o) => { (window.__o = window.__o || []).push(o); } }"); q = open_page(ph); q.unroute('https://server.arcgisonline.com/**'); q.route('https://server.arcgisonline.com/**', lambda r: r.fulfill(status=200, body=TILE, headers={'content-type': 'image/png', 'access-control-allow-origin': '*'}))
    q.wait_for_timeout(1500); cover(q, 'phone: flat map fills the screen from edge to edge', [['flat', 0, 79, 1], ['flat', 10, 170, 1.5]])

    # ── phone: views, rotation, everything reachable
    fit = "[...document.querySelectorAll('#tabs button, #btnView, #btnNav, #rail button.prime')].filter(e => getComputedStyle(e).display !== 'none').every(e => { const r = e.getBoundingClientRect(); return r.width > 30 && r.left >= 0 && r.right <= innerWidth + .5 && r.bottom <= innerHeight + .5; })"
    check('phone upright: all view tabs and dock keys are on screen', q.evaluate(fit))
    q.tap('#btnMore'); n = q.evaluate("[...document.querySelectorAll('#rail button')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.top >= 0 && r.bottom <= innerHeight + .5; }).length"); check('More shows every panel', n == 19, str(n)); q.tap('#btnMore')
    q.tap('#btnView'); q.tap('#viewctl button[data-views="2"]'); q.wait_for_timeout(500); check('phone: two views from the view menu', q.evaluate("ZOPS.S.views") == 2 and not q.evaluate("document.querySelector('#viewctl').classList.contains('open')"))
    q.tap('#btnView'); q.tap('#btnRotate'); q.tap('#btnView'); q.tap('#btnRotate')
    check('Rotate asks the app for landscape, then back to auto', q.evaluate("window.__o") == ['landscape', 'auto'], str(q.evaluate("window.__o")))
    q.set_viewport_size({'width': 892, 'height': 412}); q.wait_for_timeout(900)
    side = q.evaluate("(() => { const r = document.querySelector('#rail').getBoundingClientRect(), p = document.querySelector('#panes').getBoundingClientRect(), c = ZOPS.panes.A.view.canvas.getBoundingClientRect(); return [r.width < 80, p.width > 800, p.height > 360, Math.abs(c.height - p.height) < 2]; })()")
    check('phone on its side: slim key column, the map gets the rest and resizes', side == [True] * 4 and q.evaluate(fit), str(side)); q.screenshot(path=f'{OUT}/v54_landscape.png'); br.close()
check('no page errors', not errors, '; '.join(errors)[:300])
print(f"\n{sum(1 for _, ok in results if ok)}/{len(results)} passed"); sys.exit(0 if all(ok for _, ok in results) else 1)
