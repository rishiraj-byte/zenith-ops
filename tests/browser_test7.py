"""v5.1 end-to-end test: the Zadien assistant dock. Real HTTP mock servers stand in for Zadien (simple JSON API with a
token, and an OpenAI-style one) and for Ollama (/api/tags, /api/chat). The page reaches them through the PC launcher's
/ai relay, exactly as on a real PC. Covers: auto fallback Zadien → local AI → built-in navigator, ACTION lines driving
the app, model listing, the relay's guards, settings persistence and the phone layout.
Usage: python3 -I browser_test7.py [outdir]"""
import json, os, socket, subprocess, sys, threading, time, urllib.error, urllib.parse, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp/zops_shots7'; os.makedirs(OUT, exist_ok=True)
src2 = open(os.path.join(HERE, 'browser_test2.py')).read()
exec(src2[src2.index('def body(path)'):src2.index('with sync_playwright()')].replace('PORT', 'PORT7'), globals())
M1 = os.path.join(HERE, 'mocks'); M2 = os.path.join(HERE, 'mocks2')
PORT7, P_OLL, P_ZAD, P_OAI, P_DEAD = 8807, 18434, 18435, 18436, 18437
results, errors = [], []
def check(name, cond, detail=''):
    results.append((name, bool(cond))); print(('PASS ' if cond else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))
J = lambda d, ct='application/json': {'status': 200, 'body': d if isinstance(d, str) else json.dumps(d), 'headers': {'content-type': ct, 'access-control-allow-origin': '*'}}

# ── mock brains ─────────────────────────────────────────────────────────────────────────────────────────────────────
seen = {'ollama': [], 'zadien': [], 'oai': []}
def make(kind):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a): pass
        def send(self, code, obj):
            b = (obj if isinstance(obj, str) else json.dumps(obj)).encode(); self.send_response(code)
            self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
        def do_GET(self):
            if kind == 'ollama' and self.path == '/api/tags': return self.send(200, {'models': [{'name': 'llama3.2:1b', 'model': 'llama3.2:1b'}, {'name': 'qwen2.5:1.5b', 'model': 'qwen2.5:1.5b'}]})
            if kind == 'oai' and self.path == '/v1/models': return self.send(200, {'object': 'list', 'data': [{'id': 'qwen2.5:3b-instruct', 'object': 'model'}]})
            self.send(404, {'error': 'not found'})
        def do_POST(self):
            n = int(self.headers.get('Content-Length') or 0); req = json.loads(self.rfile.read(n) or b'{}')
            seen[kind].append({'path': self.path, 'auth': self.headers.get('Authorization'), 'req': req})
            if kind == 'ollama' and self.path == '/api/chat':
                last = req['messages'][-1]['content'].lower()
                if 'hide the satellites' in last: txt = 'Hiding satellites.\nACTION {"do":"layer","name":"satellites","on":false}'
                elif 'tokyo' in last: txt = 'Taking you to Tokyo.\nACTION {"do":"goto","place":"Tokyo"}'
                else: txt = 'Local brain here: I can see the live data.'
                return self.send(200, {'model': req.get('model'), 'created_at': '2026-11-25T00:00:00Z', 'message': {'role': 'assistant', 'content': txt}, 'done': True})
            if kind == 'zadien':
                if self.headers.get('Authorization') != 'Bearer s3cret': return self.send(401, {'error': 'bad token'})
                return self.send(200, {'reply': 'Zadien here, opening the events board.\nACTION {"do":"panel","name":"events"}'})
            if kind == 'oai' and self.path == '/v1/chat/completions':
                return self.send(200, {'id': 'x', 'object': 'chat.completion', 'choices': [{'index': 0, 'message': {'role': 'assistant', 'content': 'OpenAI-style Zadien online.'}, 'finish_reason': 'stop'}]})
            self.send(404, {'error': 'not found'})
    return H
for port, kind in ((P_OLL, 'ollama'), (P_ZAD, 'zadien'), (P_OAI, 'oai')):
    s = ThreadingHTTPServer(('127.0.0.1', port), make(kind)); threading.Thread(target=s.serve_forever, daemon=True).start()

srv = subprocess.Popen([sys.executable, '-I', os.path.join(HERE, '..', 'pc', 'zenith_ops.py'), '--no-browser', '--port', str(PORT7)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
import atexit; atexit.register(srv.terminate)
for _ in range(50):
    try: socket.create_connection(('127.0.0.1', PORT7), 0.2).close(); break
    except OSError: time.sleep(0.1)

# ── the relay's guards, straight over HTTP ────────────────────────────────────────────────────────────────────────
def relay(job, headers=None):
    h = {'Content-Type': 'application/json', 'X-Zops': '1', **(headers or {})}
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(urllib.request.Request(f'http://127.0.0.1:{PORT7}/ai', data=json.dumps(job).encode(), method='POST', headers=h), timeout=10) as r: return r.status, r.read().decode()
    except urllib.error.HTTPError as e: return e.code, e.read().decode()
st, b = relay({'url': f'http://127.0.0.1:{P_OLL}/api/tags'})
check('relay: page → launcher → local Ollama works', st == 200 and 'qwen2.5:1.5b' in b, f'{st} {b[:60]}')
st1, _ = relay({'url': f'http://127.0.0.1:{P_OLL}/api/tags'}, {'X-Zops': ''})
st2, _ = relay({'url': 'http://8.8.8.8/api/tags'})
st3, _ = relay({'url': 'http://example.com/api/tags'})
st4, _ = relay({'url': f'http://127.0.0.1:{P_OLL}/api/tags'}, {'Host': 'evil.example:80'})
st5, _ = relay({'url': f'http://127.0.0.1:{P_OLL}/api/tags'}, {'Origin': 'https://evil.example'})
check('relay refuses: no app header, public IP, public name, foreign Host (DNS rebinding), foreign Origin', [st1, st2, st3, st4, st5] == [403] * 5, str([st1, st2, st3, st4, st5]))
st6, b6 = relay({'url': f'http://127.0.0.1:{P_DEAD}/api/tags', 'timeout': 3})
check('relay: a stopped server → 502 "not reachable"', st6 == 502 and 'not reachable' in b6, f'{st6} {b6[:70]}')

def routes(page):
    mock(page)
    page.route('https://nominatim.openstreetmap.org/search**', lambda r: r.fulfill(**J([{'lat': '35.6812', 'lon': '139.7671', 'name': 'Tokyo', 'display_name': 'Tokyo, Japan', 'boundingbox': ['35.5', '35.9', '139.5', '139.95']}] if 'tokyo' in r.request.url.lower() else [{'lat': '22.5726', 'lon': '88.3639', 'name': 'Kolkata', 'display_name': 'Kolkata, West Bengal, India', 'boundingbox': ['22.45', '22.64', '88.24', '88.47']}])))

def say(page, text, wait=15000):
    n = page.locator('#aiPanel .ai-msg.bot:not(.wait)').count()
    page.fill('#aiInput', text); page.press('#aiInput', 'Enter')
    page.wait_for_function(f"document.querySelectorAll('#aiPanel .ai-msg.bot:not(.wait)').length > {n}", timeout=wait)
    return page.locator('#aiPanel .ai-msg.bot:not(.wait)').last.inner_text()
def setai(page, **kw): page.evaluate(f"Object.assign(ZOPS.S.ai, {json.dumps(kw)}, {{ _kind: null }})")

with sync_playwright() as p:
    br = p.chromium.launch()
    ctx = br.new_context(viewport={'width': 1366, 'height': 768}, geolocation={'latitude': 22.5726, 'longitude': 88.3639, 'accuracy': 15}, permissions=['geolocation'])
    page = ctx.new_page()
    page.on('console', lambda m: m.type == 'error' and 'Failed to load resource' not in m.text and errors.append('console: ' + m.text)); page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    routes(page)
    page.add_init_script("if (!sessionStorage.getItem('v7init')) { sessionStorage.setItem('v7init', '1'); localStorage.clear(); localStorage.setItem('zops.settings.v1', JSON.stringify({paneA:'flat'})); }")
    page.goto(f'http://127.0.0.1:{PORT7}/'); page.wait_for_timeout(8000)

    page.click('#btnAi'); page.wait_for_timeout(400)
    vis = page.evaluate("(() => { const d = document.querySelector('#aiDock'), r = d.getBoundingClientRect(); return !d.hidden && r.width > 300 && r.height > 300 && r.right <= innerWidth && r.bottom <= innerHeight; })()")
    check('Zadien button opens the dock (chat, suggestions, Connections)', vis and page.locator('#aiPanel .ai-chips button').count() >= 5 and page.locator('#aiPanel details.ai-setup').count() == 1)
    check('typing focus lands in the message box', page.evaluate("document.activeElement && document.activeElement.id") == 'aiInput')

    # built-in navigator (no AI needed): commands run at once
    txt = say(page, 'show wind')
    check('"show wind" → wind overlay on, without any AI', page.evaluate("ZOPS.S.wx.mode") == 'wind' and 'Wind overlay on' in txt and 'Navigator' in txt, txt.replace('\n', ' | '))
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

    # no AI reachable: answers come from the live data, and the dock says why
    setai(page, mode='auto', zadienUrl=f'http://127.0.0.1:{P_DEAD}', localUrl=f'http://127.0.0.1:{P_DEAD}')
    txt = say(page, "what's overhead?", 30000)
    check('all AIs down → navigator answers from live data, with the reason shown', 'Above you now' in txt and 'No AI answered' in txt and 'Zadien' in txt and 'Local AI' in txt, txt.replace('\n', ' | ')[:200])

    # local Ollama (Qwen picked from the model list), Zadien down → falls back
    page.click('#aiPanel details.ai-setup summary') if not page.evaluate("document.querySelector('#aiPanel details.ai-setup').open") else None
    page.fill('#aiPanel [data-ai="localUrl"]', f'http://127.0.0.1:{P_OLL}'); page.dispatch_event('#aiPanel [data-ai="localUrl"]', 'change')
    page.click('#aiPanel [data-aitest="local"]'); page.wait_for_function("document.querySelector('#aiTestL').textContent.includes('online')", timeout=10000)
    opts = page.evaluate("[...document.querySelectorAll('#aiPanel [data-ai=\"localModel\"] option')].map(o => [o.value, o.selected])")
    check('Test + list models: Ollama online, Qwen chosen by default', len(opts) == 2 and ['qwen2.5:1.5b', True] in opts and page.evaluate("ZOPS.S.ai.localModel") == 'qwen2.5:1.5b', f"{opts} · {page.inner_text('#aiTestL')}")
    txt = say(page, 'how many aircraft are tracked right now?', 30000)
    last = seen['ollama'][-1]['req'] if seen['ollama'] else {}
    sysmsg = (last.get('messages') or [{}])[0].get('content', '')
    check('auto: Zadien unreachable → local Ollama answers (model shown)', 'Local brain here' in txt and 'Local AI · qwen2.5:1.5b' in txt, txt.replace('\n', ' | ')[:120])
    check('Ollama got stream:false, the Qwen model and the live app picture', last.get('stream') is False and last.get('model') == 'qwen2.5:1.5b' and 'LIVE DATA' in sysmsg and 'AIRCRAFT:' in sysmsg and 'USER LOCATION: 22.573, 88.364' in sysmsg, sysmsg[sysmsg.find('LIVE DATA'):][:160].replace('\n', ' | '))
    txt = say(page, 'can you hide the satellites for me', 30000); page.wait_for_timeout(400)
    check('AI reply with an ACTION line drives the app (satellites layer off), ACTION text hidden', page.evaluate("ZOPS.S.layers.sats") is False and 'ACTION' not in txt and 'Satellites layer off' in txt, txt.replace('\n', ' | ')[:120])

    # Zadien: simple JSON API with a token
    setai(page, mode='zadien', zadienUrl=f'http://127.0.0.1:{P_ZAD}/chat', zadienToken='wrong', zadienKind='auto')
    txt = say(page, 'anything big happening?', 30000)
    check('Zadien with a wrong token → clear 401 error', 'HTTP 401' in txt and 'Zadien' in txt, txt.replace('\n', ' | ')[:160])
    setai(page, zadienToken='s3cret')
    txt = say(page, 'anything big happening?', 30000); page.wait_for_timeout(500)
    z = seen['zadien'][-1]
    check('Zadien (simple API, auto-detected) answers with its token, and opens Events', 'Zadien here' in txt and z['auth'] == 'Bearer s3cret' and z['req'].get('message') == 'anything big happening?' and page.evaluate("document.querySelector('#drawer-events').classList.contains('open')"), txt.replace('\n', ' | ')[:120])
    page.click('#drawer-events .close')

    # Zadien as an OpenAI-style server: detected and tested from Connections
    page.fill('#aiPanel [data-ai="zadienUrl"]', f'http://127.0.0.1:{P_OAI}'); page.dispatch_event('#aiPanel [data-ai="zadienUrl"]', 'change')
    page.click('#aiPanel [data-aitest="zadien"]'); page.wait_for_function("/online|HTTP|reach/.test(document.querySelector('#aiTestZ').textContent)", timeout=15000)
    zt = page.inner_text('#aiTestZ'); oreq = seen['oai'][-1]['req'] if seen['oai'] else {}
    check('Test Zadien: OpenAI-style API detected (/v1/models → /v1/chat/completions)', 'openai' in zt and 'OpenAI-style Zadien online' in zt and oreq.get('model') == 'qwen2.5:3b-instruct', zt)
    page.screenshot(path=f'{OUT}/v51_02_dock_desktop.png')

    # settings survive a restart; detected API type is not stored
    page.evaluate("ZOPS.S.ai.mode = 'auto'"); page.select_option('#aiPanel [data-ai="mode"]', 'local'); page.wait_for_timeout(200)
    page.reload(); page.wait_for_timeout(6000)
    ai = page.evaluate("ZOPS.S.ai"); raw = json.loads(page.evaluate("localStorage.getItem('zops.settings.v1')"))['ai']
    check('assistant settings persist (brain, addresses, model); detection cache not saved', ai['mode'] == 'local' and ai['zadienUrl'].endswith(str(P_OAI)) and ai['localModel'] == 'qwen2.5:1.5b' and '_kind' not in raw, json.dumps(raw)[:160])

    # phone: dock is a bottom sheet; after the app moves it folds to its title bar
    ph = br.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, geolocation={'latitude': 22.5726, 'longitude': 88.3639, 'accuracy': 15}, permissions=['geolocation'])
    pp = ph.new_page(); pp.on('pageerror', lambda e: errors.append('phone pageerror: ' + str(e))); routes(pp)
    pp.goto(f'http://127.0.0.1:{PORT7}/'); pp.wait_for_timeout(7000)
    top = pp.evaluate("(() => { const t = document.querySelector('#top'); return [t.scrollWidth, t.clientWidth, document.querySelector('#btnAi').getBoundingClientRect().right <= innerWidth]; })()")
    check('phone: top bar still fits with the Zadien button', top[0] <= top[1] + 1 and top[2], str(top))
    pp.tap('#btnAi'); pp.wait_for_timeout(400)
    r = pp.evaluate("(() => { const r = document.querySelector('#aiDock').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right), Math.round(r.height)]; })()")
    check('phone: dock is a bottom sheet beside the rail', r[1] == 390 and 40 <= r[0] <= 60 and 400 < r[2] < 600, str(r))
    pp.screenshot(path=f'{OUT}/v51_03_phone_dock.png')
    say(pp, 'show me the flat map'); pp.wait_for_timeout(500)
    check('phone: after a command the dock folds so the result shows', pp.evaluate("document.querySelector('#aiDock').classList.contains('min')") and pp.evaluate("ZOPS.S.paneA") == 'flat')
    pp.screenshot(path=f'{OUT}/v51_04_phone_folded.png')
    br.close()

check('no page errors', not errors, '; '.join(errors)[:300])
print(f"\n{sum(1 for _, ok in results if ok)}/{len(results)} passed")
sys.exit(0 if all(ok for _, ok in results) else 1)
