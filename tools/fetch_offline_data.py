#!/usr/bin/env python3
"""Download the world map, star catalog and a fresh satellite set into www/data/ so the app
(and the APK built afterwards) works fully offline from first launch. Standard library only.
Run on a PC with internet:  python3 tools/fetch_offline_data.py"""
import os, sys, urllib.request
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'www', 'data')
FILES = {
    'countries-110m.json': 'https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json',
    'stars.6.json': 'https://cdn.jsdelivr.net/npm/d3-celestial@0.7.35/data/stars.6.json',
    'starnames.json': 'https://cdn.jsdelivr.net/npm/d3-celestial@0.7.35/data/starnames.json',
    'constellations.lines.json': 'https://cdn.jsdelivr.net/npm/d3-celestial@0.7.35/data/constellations.lines.json',
    'constellations.json': 'https://cdn.jsdelivr.net/npm/d3-celestial@0.7.35/data/constellations.json',
    'messier.json': 'https://cdn.jsdelivr.net/npm/d3-celestial@0.7.35/data/messier.json',
}
os.makedirs(ROOT, exist_ok=True)
ok = True
for name, url in FILES.items():
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'ZenithOps/1.0 data fetch'})
        data = urllib.request.urlopen(req, timeout=60).read()
        open(os.path.join(ROOT, name), 'wb').write(data)
        print(f'OK   {name:28s} {len(data)/1024:8.0f} KB')
    except Exception as e:
        ok = False
        print(f'FAIL {name:28s} {e}')
# Fresh satellite elements (CelesTrak 'active' group) in the same format as the bundled snapshot
try:
    import json, datetime
    txt = urllib.request.urlopen(urllib.request.Request('https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=tle', headers={'User-Agent': 'ZenithOps/1.0'}), timeout=90).read().decode()
    L = [l.rstrip() for l in txt.splitlines() if l.strip()]
    recs = [{'name': L[i].strip(), 'line1': L[i+1], 'line2': L[i+2]} for i in range(0, len(L) - 2, 3) if L[i+1].startswith('1 ') and L[i+2].startswith('2 ')]
    if len(recs) > 1000:
        json.dump({'generatedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'source': 'CelesTrak active', 'records': recs}, open(os.path.join(ROOT, 'satellite-active.json'), 'w'))
        print(f'OK   satellite-active.json        {len(recs)} satellites (replaces the June 2026 snapshot)')
except Exception as e:
    print(f'SKIP satellite refresh: {e} (keeping the bundled snapshot)')
sys.exit(0 if ok else 1)
