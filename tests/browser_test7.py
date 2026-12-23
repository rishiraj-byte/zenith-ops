"""Navigator test: the command box drives the app and answers from live data on the device, with no AI and no relay.
Usage: python3 -I browser_test7.py [outdir]"""
import json, os, re, socket, subprocess, sys, threading, time, urllib.error, urllib.parse, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp/zops_shots7'; os.makedirs(OUT, exist_ok=True)
src2 = open(os.path.join(HERE, 'browser_test2.py')).read()
exec(src2[src2.index('def body(path)'):src2.index('with sync_playwright()')].replace('PORT', 'PORT7'), globals())
M1 = os.path.join(HERE, 'mocks'); M2 = os.path.join(HERE, 'mocks2')
PORT7 = 8807
results, errors = [], []
def check(name, cond, detail=''):
    results.append((name, bool(cond))); print(('PASS ' if cond else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))
J = lambda d, ct='application/json': {'status': 200, 'body': d if isinstance(d, str) else json.dumps(d), 'headers': {'content-type': ct, 'access-control-allow-origin': '*'}}

srv = subprocess.Popen([sys.executable, '-I', os.path.join(HERE, '..', 'pc', 'zenith_ops.py'), '--no-browser', '--port', str(PORT7)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
import atexit; atexit.register(srv.terminate)
for _ in range(50):
    try: socket.create_connection(('127.0.0.1', PORT7), 0.2).close(); break
    except OSError: time.sleep(0.1)

# ── a request to the relay that earlier versions had ────────────────────────────────────────────────────────────────────────
def relay(job, headers=None):
    h = {'Content-Type': 'application/json', 'X-Zops': '1', **(headers or {})}
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(urllib.request.Request(f'http://127.0.0.1:{PORT7}/ai', data=json.dumps(job).encode(), method='POST', headers=h), timeout=10) as r: return r.status, r.read().decode()
    except urllib.error.HTTPError as e: return e.code, e.read().decode()

def routes(page):
    mock(page)
    page.route('https://nominatim.openstreetmap.org/search**', lambda r: r.fulfill(**J([{'lat': '35.6812', 'lon': '139.7671', 'name': 'Tokyo', 'display_name': 'Tokyo, Japan', 'boundingbox': ['35.5', '35.9', '139.5', '139.95']}] if 'tokyo' in r.request.url.lower() else [{'lat': '22.5726', 'lon': '88.3639', 'name': 'Kolkata', 'display_name': 'Kolkata, West Bengal, India', 'boundingbox': ['22.45', '22.64', '88.24', '88.47']}])))

def say(page, text, wait=15000):
    n = page.locator('#navPanel .nk-msg.bot:not(.wait)').count()
    page.fill('#navInput', text); page.press('#navInput', 'Enter')
    page.wait_for_function(f"document.querySelectorAll('#navPanel .nk-msg.bot:not(.wait)').length > {n}", timeout=wait)
    return page.locator('#navPanel .nk-msg.bot:not(.wait)').last.inner_text()

with sync_playwright() as p:
    br = p.chromium.launch()
    ctx = br.new_context(viewport={'width': 1366, 'height': 768}, geolocation={'latitude': 22.5726, 'longitude': 88.3639, 'accuracy': 15}, permissions=['geolocation'])
    page = ctx.new_page()
    page.on('console', lambda m: m.type == 'error' and 'Failed to load resource' not in m.text and errors.append('console: ' + m.text)); page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    routes(page)
    page.add_init_script("if (!sessionStorage.getItem('v7init')) { sessionStorage.setItem('v7init', '1'); localStorage.clear(); localStorage.setItem('zops.settings.v1', JSON.stringify({paneA:'flat'})); }")
    page.goto(f'http://127.0.0.1:{PORT7}/'); page.wait_for_timeout(8000)

    page.click('#btnNav'); page.wait_for_timeout(400)
    vis = page.evaluate("(() => { const d = document.querySelector('#navDock'), r = d.getBoundingClientRect(); return !d.hidden && r.width > 300 && r.height > 300 && r.right <= innerWidth && r.bottom <= innerHeight; })()")
    check('Navigator button opens the box (commands, suggestions, no connections)', vis and page.locator('#navPanel .nk-chips button').count() >= 5 and page.locator('#navPanel details.nk-setup').count() == 0)
    check('typing focus lands in the message box', page.evaluate("document.activeElement && document.activeElement.id") == 'navInput')

    # built-in navigator (no AI needed): commands run at once
    txt = say(page, 'show wind')
    check('"show wind" → wind overlay on, without any AI', page.evaluate("ZOPS.S.wx.mode") == 'wind' and 'Wind overlay on' in txt , txt.replace('\n', ' | '))
    txt = say(page, 'go to Tokyo'); page.wait_for_timeout(1200)
    a = page.evaluate("ZOPS.S.area && [ZOPS.S.area.name, ZOPS.S.area.lat, ZOPS.S.area.lon]")
    c = page.evaluate("[ZOPS.panes.A.view.cLat, ZOPS.panes.A.view.cLon]")
    check('"go to Tokyo" → place search + map flies there', a and a[0] == 'Tokyo' and abs(c[0] - 35.7) < 1.5 and abs(c[1] - 139.7) < 1.5 and 'Showing Tokyo' in txt, f'{a} map centre {c} · {txt[:60]}')
    page.screenshot(path=f'{OUT}/v51_01_tokyo.png')
    txt = say(page, 'fisheye'); page.wait_for_timeout(600)
    check('"fisheye" → AR view in fisheye mode', page.evaluate("ZOPS.S.paneA") == 'ar' and page.evaluate("ZOPS.S.arMode") == 'fisheye', txt[:80])
    say(page, 'turn off the wind'); say(page, 'show the globe'); page.wait_for_timeout(500)
    check('"turn off the wind", "show the globe"', page.evaluate("ZOPS.S.wx.mode") is None and page.evaluate("ZOPS.S.paneA") == 'globe')
    txt = say(page, 'open cyclones'); page.wait_for_timeout(500)
    check('"open cyclones" → Storm Ops drawer', page.evaluate("document.querySelector('#drawer-storms').classList.contains('open')"), txt[:80])
    page.click('#drawer-storms .close')

    txt = say(page, "what's overhead?", 30000)
    check('questions are answered from live data', 'Above you now' in txt, txt[:120])
    txt = say(page, 'two views'); page.wait_for_timeout(700)
    check('"two views" → two linked panes', page.evaluate("['A','B','C'].filter(s => ZOPS.panes[s]).length") == 2, txt[:80])
    say(page, 'one view'); page.wait_for_timeout(500)
    check('"one view" → back to one', page.evaluate("['A','B','C'].filter(s => ZOPS.panes[s]).length") == 1)
    txt = say(page, 'write me a poem')
    check('no AI in the public build: free questions get the command list', 'I can run commands' in txt, txt[:80])
    src = open(os.path.join(HERE, '..', 'www', 'app.js'), encoding='utf-8').read() + open(os.path.join(HERE, '..', 'www', 'index.html'), encoding='utf-8').read() + open(os.path.join(HERE, '..', 'pc', 'zenith_ops.py'), encoding='utf-8').read()
    check('no AI endpoints or relay in the shipped code', not re.search(r'11434|/api/chat|chat/completions|ai_relay|ts\.net', src, re.I) and relay({'url': 'http://127.0.0.1:1/', 'method': 'GET'})[0] in (403, 404, 501))

    # phone: dock is a bottom sheet; after the app moves it folds to its title bar
    ph = br.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, geolocation={'latitude': 22.5726, 'longitude': 88.3639, 'accuracy': 15}, permissions=['geolocation'])
    pp = ph.new_page(); pp.on('pageerror', lambda e: errors.append('phone pageerror: ' + str(e))); routes(pp)
    pp.goto(f'http://127.0.0.1:{PORT7}/'); pp.wait_for_timeout(7000)
    top = pp.evaluate("(() => { const t = document.querySelector('#top'); return [t.scrollWidth, t.clientWidth, document.querySelector('#btnNav').getBoundingClientRect().right <= innerWidth]; })()")
    check('phone: top bar still fits with the Navigator button', top[0] <= top[1] + 1 and top[2], str(top))
    pp.tap('#btnNav'); pp.wait_for_timeout(400)
    r = pp.evaluate("(() => { const r = document.querySelector('#navDock').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right), Math.round(r.height)]; })()")
    check('phone: the box is a full-width bottom sheet', r[1] == 390 and r[0] == 0 and 400 < r[2] < 600, str(r))
    pp.screenshot(path=f'{OUT}/v51_03_phone_dock.png')
    say(pp, 'show me the flat map'); pp.wait_for_timeout(500)
    check('phone: after a command the dock folds so the result shows', pp.evaluate("document.querySelector('#navDock').classList.contains('min')") and pp.evaluate("ZOPS.S.paneA") == 'flat')
    pp.screenshot(path=f'{OUT}/v51_04_phone_folded.png')
    br.close()

check('no page errors', not errors, '; '.join(errors)[:300])
print(f"\n{sum(1 for _, ok in results if ok)}/{len(results)} passed")
sys.exit(0 if all(ok for _, ok in results) else 1)
