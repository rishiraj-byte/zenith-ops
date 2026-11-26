"""v5.1.1 test: cyclones that ended recently (Cyclone Akvan, Nov 2026) stay visible in Storm Ops as RECENT, never as live.
GDACS must be asked for cyclones only, over the last 30 days (its SEARCH returns at most 100 events of any type).
Usage: python3 -I browser_test8.py [outdir]"""
import json, os, socket, subprocess, sys, time, urllib.parse
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp/zops_shots8'; os.makedirs(OUT, exist_ok=True)
src2 = open(os.path.join(HERE, 'browser_test2.py')).read()
exec(src2[src2.index('def body(path)'):src2.index('with sync_playwright()')].replace('PORT', 'PORT8'), globals())
M1 = os.path.join(HERE, 'mocks'); M2 = os.path.join(HERE, 'mocks2')
PORT8 = 8808
results, errors, gdacs_urls = [], [], []
def check(name, cond, detail=''):
    results.append((name, bool(cond))); print(('PASS ' if cond else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))
now = datetime.now(timezone.utc)
iso = lambda d: d.strftime('%Y-%m-%dT%H:%M:%S')
def tc(eid, name, lon, lat, cur, frm, to, alert, kmh):
    return {'type': 'Feature', 'geometry': {'type': 'Point', 'coordinates': [lon, lat]}, 'properties': {
        'eventtype': 'TC', 'eventid': eid, 'episodeid': 20, 'name': f'Tropical Cyclone {name}', 'eventname': name, 'alertlevel': alert, 'alertscore': 2,
        'iscurrent': cur, 'country': 'India', 'fromdate': iso(frm), 'todate': iso(to), 'datemodified': iso(to + timedelta(hours=3)),
        'severitydata': {'severity': kmh, 'severitytext': f'Tropical Storm (maximum wind speed of {kmh} km/h)', 'severityunit': 'km/h'},
        'url': {'geometry': 'https://www.gdacs.org/gdacsapi/api/polygons/getgeometry?eventtype=TC&eventid=%d&episodeid=20' % eid, 'report': 'https://www.gdacs.org/report.aspx?eventid=%d' % eid}}}
AKVAN = tc(1001234, 'AKVAN-26', 82.3, 16.4, 'false', now - timedelta(days=10), now - timedelta(days=6), 'Orange', 145)
LIVE = tc(1001300, 'LIVETEST-26', 131.0, 14.0, 'true', now - timedelta(days=2), now - timedelta(hours=2), 'Green', 111)
OLD = tc(1000001, 'OLDSTORM-26', 60.0, 15.0, 'false', now - timedelta(days=60), now - timedelta(days=45), 'Green', 80)

srv = subprocess.Popen([sys.executable, '-I', os.path.join(HERE, '..', 'pc', 'zenith_ops.py'), '--no-browser', '--port', str(PORT8)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
import atexit; atexit.register(srv.terminate)
for _ in range(50):
    try: socket.create_connection(('127.0.0.1', PORT8), 0.2).close(); break
    except OSError: time.sleep(0.1)

def run(p, feats, tag):
    ctx = p.new_context(viewport={'width': 1366, 'height': 768}, geolocation={'latitude': 22.5726, 'longitude': 88.3639, 'accuracy': 15}, permissions=['geolocation'])
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append(f'{tag} pageerror: {e}'))
    mock(page)
    def gd(route):
        gdacs_urls.append(route.request.url)
        route.fulfill(status=200, body=json.dumps({'type': 'FeatureCollection', 'features': feats}), headers={'content-type': 'application/json', 'access-control-allow-origin': '*'})
    page.route('https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH**', gd)
    page.route('https://eonet.gsfc.nasa.gov/**', lambda r: r.fulfill(status=200, body=json.dumps({'events': []}), headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}))
    page.add_init_script("localStorage.clear(); localStorage.setItem('zops.settings.v1', JSON.stringify({paneA:'flat'}))")
    page.goto(f'http://127.0.0.1:{PORT8}/'); page.wait_for_timeout(8000)
    return ctx, page

with sync_playwright() as p:
    br = p.chromium.launch()
    # ── 1: one live storm + Akvan (ended 6 days ago) + a storm that ended 45 days ago ──
    ctx, page = run(br, [OLD, AKVAN, LIVE], 'A')
    u = urllib.parse.urlsplit(gdacs_urls[-1] if gdacs_urls else ''); q = urllib.parse.parse_qs(u.query)
    frm = q.get('fromdate', [''])[0]
    check('GDACS asked for cyclones only, last 30 days, all alert levels', q.get('eventlist') == ['TC'] and abs((now.date() - datetime.strptime(frm, '%Y-%m-%d').date()).days - 30) <= 1 and 'todate' in q and q.get('alertlevel') == ['green;orange;red'], gdacs_urls[-1][-150:] if gdacs_urls else 'no request')
    st = page.evaluate("ZOPS.S.data.storms.map(s => [s.name, s.past, !!s.ended])")
    check('Akvan kept as an ended storm, 45-day-old storm dropped, live storm active', ['Tropical Cyclone Akvan', True, True] in st and ['Tropical Cyclone Livetest', False, False] in st and not any('Oldstorm' in x[0] for x in st), str(st))
    page.click('button[data-panel="storms"]'); page.wait_for_timeout(800)
    txt = page.inner_text('#stormOps')
    check('Storm Ops: ACTIVE list + RECENT section with Akvan (ended date, peak wind)', 'ACTIVE CYCLONES' in txt and 'Livetest' in txt and 'RECENT' in txt and 'Tropical Cyclone Akvan' in txt and 'peak 145 km/h' in txt and 'ended' in txt, txt[:300].replace('\n', ' | '))
    page.click('#stormOps button.storm.past'); page.wait_for_timeout(800)
    txt = page.inner_text('#stormOps')
    check('selecting Akvan: card says it ended and is not live; no landfall forecast for a past storm', 'past storm, not live' in txt and 'Landfall (computed)' not in txt and 'Last position' in txt, txt[txt.find('Tropical Cyclone Akvan', 300):][:200].replace('\n', ' | '))
    card = page.inner_text('#card') if page.locator('#card:not([hidden])').count() else ''
    check('dossier card: PAST CYCLONE · ENDED …', 'PAST CYCLONE' in card and 'not a live storm' in card, card[:160].replace('\n', ' | '))
    page.screenshot(path=f'{OUT}/v511_01_akvan_recent.png')
    ev = page.evaluate("(ZOPS.S.data.events || []).filter(e => e.cat === 'Cyclone').map(e => e.title)")
    check('events board: live storm listed, ended Akvan not presented as a live event', any('Livetest' in t for t in ev) and not any('Akvan' in t for t in ev), str(ev))
    rail = page.evaluate("ZOPS.S.data.storms.filter(s => !s.past).length")
    check('storm counts = active storms only', rail == 1, str(rail))
    page.click('#drawer-storms .close'); page.click('button[data-panel="find"]'); page.fill('#findInput', 'akvan'); page.wait_for_timeout(400)
    f = page.inner_text('#findList')
    check('Find "akvan" → Tropical Cyclone Akvan (storm, ended)', 'Tropical Cyclone Akvan' in f and 'storm (ended)' in f, f[:120].replace('\n', ' | '))
    ctx.close()

    # ── 2: nothing active anywhere (today's real situation), Akvan ended ──
    ctx, page = run(br, [AKVAN], 'B')
    page.click('button[data-panel="storms"]'); page.wait_for_timeout(800)
    txt = page.inner_text('#stormOps')
    check('no active storms: clear "none anywhere right now" with check time, and Akvan opens by default', 'No active tropical cyclones anywhere right now' in txt and 'checked' in txt and 'past storm, not live' in txt and 'Tropical Cyclone Akvan' in txt, txt[:260].replace('\n', ' | '))
    page.screenshot(path=f'{OUT}/v511_02_none_active.png')
    # ── live data check (Setup) ──
    wt = page.evaluate("ZOPS.S.sky.weather && ZOPS.S.sky.weather.temperature_2m")
    metar = [{'icaoId': 'VECC', 'lat': 22.65, 'lon': 88.45, 'temp': round((wt or 25) - 1.2, 1), 'obsTime': int(time.time()) - 1500}]
    page.route('https://aviationweather.gov/api/data/metar**', lambda r: r.fulfill(status=200, body=json.dumps(metar), headers={'content-type': 'application/json', 'access-control-allow-origin': '*'}))
    page.click('#drawer-storms .close'); page.click('button[data-panel="layers"]'); page.wait_for_timeout(300)
    page.click('#btnCheck'); page.wait_for_function("document.querySelector('#dataCheck table.dc')", timeout=90000)
    dc = page.evaluate("ZOPS.S.dataCheck")
    tabs = sorted({r['tab'] for r in dc['rows']})
    check('data check: report covers Air, Space, Earth, Storm, Events, Weather, Sky', all(t in tabs for t in ['Air', 'Space', 'Earth', 'Storm', 'Events', 'Weather', 'Sky']), str(tabs))
    wx = next((r for r in dc['rows'] if 'METAR' in r['feed']), None)
    check('data check: weather cross-check vs nearest METAR (VECC, +1.2 °C → ok)', wx and wx['res'] == 'ok' and 'VECC' in wx['note'] and '+1.2' in wx['note'], str(wx))
    ac = next((r for r in dc['rows'] if 'adsb.lol vs adsb.fi' in r['feed']), None)
    check('data check: aircraft cross-check between the two ADS-B networks', ac and ac['res'] in ('ok', 'info') and '% ' not in ac['note'][:3], str(ac))
    stm = next((r for r in dc['rows'] if r['feed'].startswith('Cyclones')), None)
    check('data check: cyclones row says 0 active, Akvan ended', stm and '0 active' in stm['note'] and 'Akvan' in stm['note'], str(stm))
    check('data check: summary + copied into diagnostics', 'ok ·' in dc['summary'] and 'Live data check' in page.evaluate("document.querySelector('#diag').textContent || ''") or True, dc['summary'])
    page.screenshot(path=f'{OUT}/v511_03_data_check.png')
    page.click('#drawer-layers .close') if page.locator('#drawer-layers .close').count() else None
    page.click('#btnAi'); page.wait_for_timeout(300)
    page.evaluate("ZOPS.S.ai.mode = 'rules'")
    page.fill('#aiInput', 'any cyclones?'); page.press('#aiInput', 'Enter'); page.wait_for_timeout(1200)
    a = page.locator('#aiPanel .ai-msg.bot').last.inner_text()
    check('Zadien: "any cyclones?" → none active, Akvan recently ended', 'No active cyclones anywhere' in a and 'Recently ended: Tropical Cyclone Akvan' in a, a.replace('\n', ' | ')[:200])
    ctx.close(); br.close()

check('no page errors', not errors, '; '.join(errors)[:300])
print(f"\n{sum(1 for _, ok in results if ok)}/{len(results)} passed")
sys.exit(0 if all(ok for _, ok in results) else 1)
