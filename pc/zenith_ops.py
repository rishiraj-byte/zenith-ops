#!/usr/bin/env python3
"""Zenith Ops - PC launcher (Ubuntu / any OS with Python 3.8+). Standard library only.

Serves the app on http://127.0.0.1:<port>, adds a /proxy endpoint for feeds that block
browser CORS (allow-listed hosts only), then opens it in a Chrome/Chromium/Edge app window
(falls back to your default browser).

  python3 zenith_ops.py                 # start + open window
  python3 zenith_ops.py --no-browser    # just serve
  python3 zenith_ops.py --port 8890
  python3 zenith_ops.py --safe-graphics # app window without GPU acceleration (if the screen flickers or colours break)
"""
import argparse, http.server, ipaddress, os, shutil, socket, socketserver, subprocess, sys, threading, time, urllib.error, urllib.parse, urllib.request, webbrowser

HERE = os.path.dirname(os.path.abspath(__file__))
WWW = next((p for p in (os.path.join(HERE, 'www'), os.path.join(HERE, '..', 'www')) if os.path.isfile(os.path.join(p, 'index.html'))), None)

ALLOWED_HOSTS = {
    'celestrak.org', 'api.adsb.lol', 'earthquake.usgs.gov',
    'eonet.gsfc.nasa.gov', 'www.gdacs.org', 'gdacs.org', 'api.gdeltproject.org', 'cdn.jsdelivr.net',
    'opensky-network.org', 'tle.ivanstanojevic.me', 'service.iris.edu', 'raw.githubusercontent.com', 'api.open-meteo.com',
    'air-quality-api.open-meteo.com', 'msi.nga.mil', 'www.ndbc.noaa.gov', 'volcano.si.edu', 'services.swpc.noaa.gov',
    'aviationweather.gov', 'firms.modaps.eosdis.nasa.gov', 'api.weather.gov', 'ornl.opendatasoft.com', 'query.wikidata.org',
    'services.arcgis.com', 'overpass-api.de', 'cwwp2.dot.ca.gov', '511on.ca', '511.alberta.ca',
    'api.tfl.gov.uk', 'hn.algolia.com', 'en.wikipedia.org', 'commons.wikimedia.org', 'll.thespacedevs.com',
    'ssd-api.jpl.nasa.gov', 'api.adsbdb.com', 'api.rainviewer.com', 'api.allorigins.win', 'r.jina.ai',
    'overpass.kumi.systems', 'content.guardianapis.com', 'www.googleapis.com',  # v3: CITY 3D fallback, Guardian, YouTube
    'nominatim.openstreetmap.org', 'geocoding-api.open-meteo.com',  # v4: area search
    'tie.digitraffic.fi', 'api.data.gov.sg',  # v4: Finland + Singapore open camera lists
    'opendata.adsb.fi',  # v4.1: third ADS-B provider
    'overpass.private.coffee', 'maps.mail.ru',  # v5: CITY 3D Overpass mirrors (OSM wiki list)
    'tamkin3.eps.harvard.edu', 'www.cbat.eps.harvard.edu',  # v5: IAU CBAT nova / supernova reports
    'www.youtube.com', 'tiles.openfreemap.org', 'photon.komoot.io',  # v5.3: YouTube @handle → channel, vector tiles, search
}
MAX_BYTES = 40 * 1024 * 1024
_CGNAT = ipaddress.ip_network('100.64.0.0/10')  # Tailscale addresses


def _private_ip(ip):
    a = ipaddress.ip_address(ip)
    if getattr(a, 'ipv4_mapped', None):
        a = a.ipv4_mapped
    return a.is_loopback or a.is_private or a.is_link_local or (a.version == 4 and a in _CGNAT)


VERSION = '5.4.0'


def _load_addon():
    """An installer may ship an add-on next to this file (none in the public build)."""
    f = os.path.join(HERE, 'zops_addon.py')
    if not os.path.isfile(f):
        return None
    import importlib.util
    spec = importlib.util.spec_from_file_location('zops_addon', f)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


ADDON = _load_addon()
MEDIA_TOKEN = __import__('secrets').token_urlsafe(18)  # per run: only the app page knows it, so other sites can't use /media
MEDIA_TYPES = ('application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/mpegurl', 'audio/x-mpegurl', 'video/', 'audio/', 'image/', 'application/octet-stream', 'binary/octet-stream', 'text/plain')
MEDIA_MAX = 25 * 1024 * 1024
UA = f'ZenithOps/{VERSION} (+desktop launcher; personal use)'


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=WWW, **kw)

    def log_message(self, fmt, *args):
        if os.environ.get('ZOPS_VERBOSE'):
            super().log_message(fmt, *args)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def do_GET(self):
        if self.path == '/__zops':  # lets a second launch find out which Zenith Ops is already serving this port
            body = f'ZenithOps {VERSION}\n{os.path.realpath(WWW)}\n'.encode()
            self.send_response(200)
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path.startswith('/proxy?'):
            return self.proxy()
        if self.path.startswith('/media?'):
            return self.media()
        if self.path in ('/', '/index.html'):
            return self.index()
        return super().do_GET()

    def do_POST(self):
        # a newer launcher of the same install asks this one to step aside (custom header = no cross-site requests)
        if self.path == '/__zops/quit' and self.headers.get('X-Zops-Quit') == '1' and self.client_address[0] == '127.0.0.1':
            self.send_response(200)
            self.send_header('Content-Length', '0')
            self.end_headers()
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        if ADDON and self.path in ADDON.PATHS:
            return ADDON.post(self)
        self.send_error(404)

    def _reply(self, status, body, ctype='text/plain; charset=utf-8', own=True):
        if isinstance(body, str):
            body = body.encode()
        self.send_response(status)
        if own:  # the relay's own refusal / connection error (not the AI server's answer)
            self.send_header('X-Zops-Relay', '1')
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def index(self):
        with open(os.path.join(WWW, 'index.html'), 'rb') as f:
            html = f.read().replace(b'<script src="boot.js">', (f'<script>window.ZOPS_PC=true;window.ZOPS_MEDIA="{MEDIA_TOKEN}"</script>\n<script src="boot.js">').encode(), 1)
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(html)))
        self.end_headers()
        self.wfile.write(html)

    def proxy(self):
        q = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        url = (q.get('u') or [''])[0]
        parts = urllib.parse.urlsplit(url)
        if parts.scheme not in ('http', 'https') or parts.hostname not in ALLOWED_HOSTS:
            self.send_error(403, 'host not allowed')
            return
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': '*/*'})
            with urllib.request.urlopen(req, timeout=30) as r:
                body = r.read(MAX_BYTES + 1)
                if len(body) > MAX_BYTES:
                    self.send_error(502, 'response too large')
                    return
                self.send_response(r.status)
                self.send_header('Content-Type', r.headers.get('Content-Type', 'application/octet-stream'))
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
        except urllib.error.HTTPError as e:
            self.send_error(e.code, str(e.reason))
        except Exception as e:  # network down, timeout, DNS...
            try:
                self.send_error(502, type(e).__name__)
            except OSError:
                pass


    def media(self):
        """Live-camera streams whose servers send no CORS header: playlists, video segments and images only, from
        public addresses, for the app page (per-run token). Used by the player only after a direct load failed."""
        q = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        url, tok = (q.get('u') or [''])[0], (q.get('t') or [''])[0]
        parts = urllib.parse.urlsplit(url)
        if tok != MEDIA_TOKEN or parts.scheme not in ('http', 'https') or not parts.hostname:
            self.send_error(403, 'not allowed')
            return
        try:
            addrs = {ai[4][0] for ai in socket.getaddrinfo(parts.hostname, parts.port or (443 if parts.scheme == 'https' else 80))}
        except OSError:
            self.send_error(502, 'DNS failed')
            return
        if not addrs or any(_private_ip(a.split('%')[0]) for a in addrs):
            self.send_error(403, 'private addresses are not proxied')
            return
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': '*/*'})
            with urllib.request.urlopen(req, timeout=20) as r:
                ctype = (r.headers.get('Content-Type') or 'application/octet-stream').lower()
                body = r.read(MEDIA_MAX + 1)
                is_m3u8 = body[:7] == b'#EXTM3U'
                if len(body) > MEDIA_MAX or not (is_m3u8 or ctype.startswith(MEDIA_TYPES)):
                    self.send_error(415, 'not a media file')
                    return
                self.send_response(r.status)
                self.send_header('Content-Type', 'application/vnd.apple.mpegurl' if is_m3u8 else ctype)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
        except urllib.error.HTTPError as e:
            self.send_error(e.code, str(e.reason))
        except Exception as e:
            try:
                self.send_error(502, type(e).__name__)
            except OSError:
                pass


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        # A browser that cancels a request (tab closed, feed timeout) is normal; keep the console clean.
        if os.environ.get('ZOPS_VERBOSE'):
            super().handle_error(request, client_address)


def port_free(port):
    try:
        with socketserver.TCPServer(('127.0.0.1', port), None, bind_and_activate=False) as t:
            t.allow_reuse_address = True
            t.server_bind()
        return True
    except OSError:
        return False


def already_running(port):
    """'same' = Zenith Ops from this install is serving the port (it reads this folder's files, so it shows this version's app),
    'freed' = an older launcher of this install was asked to stop and the port is free again, 'other' = a Zenith Ops from a
    different folder (e.g. an old copy started earlier and still running in the background), None = something else."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # never route localhost via a proxy
    get = lambda path: opener.open(urllib.request.Request(f'http://127.0.0.1:{port}{path}', headers={'User-Agent': UA}), timeout=2).read(4096)
    try:
        ver, path = (get('/__zops').decode('utf-8', 'replace').split('\n') + ['', ''])[:2]
        if path != os.path.realpath(WWW):
            return 'other'
        if ver == f'ZenithOps {VERSION}':
            return 'same'
        try:  # same install, other version (updated while it was running): ask it to stop so this version's launcher serves
            opener.open(urllib.request.Request(f'http://127.0.0.1:{port}/__zops/quit', data=b'', method='POST', headers={'User-Agent': UA, 'X-Zops-Quit': '1'}), timeout=2).read()
            for _ in range(30):
                if port_free(port):
                    return 'freed'
                time.sleep(0.1)
        except Exception:
            pass
        return 'same'  # older launchers cannot stop on request; they still serve the updated files from this folder
    except Exception:
        pass
    try:
        return 'other' if b'<title>Zenith Ops</title>' in get('/') else None
    except Exception:
        return None


def open_window(url, safe=False):
    for name in ('google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser', 'brave'):
        exe = shutil.which(name)
        if exe:
            args = [exe, f'--app={url}', '--window-size=1400,880']
            if safe:  # software rendering: avoids GPU-driver glitches (flicker, wrong colours) at some cost in speed
                args += ['--disable-gpu', '--disable-gpu-compositing']
            # snap browsers (Ubuntu's Chromium, Brave) cannot use a profile folder under ~/.config, so they keep their own
            if not (exe.startswith('/snap/') or os.path.realpath(exe).endswith('/snap')):
                args.append('--user-data-dir=' + os.path.expanduser('~/.config/zenith-ops-window'))
            subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return name
    webbrowser.open(url)
    return 'default browser'


def main():
    try:
        sys.stdout.reconfigure(line_buffering=True)  # messages show up at once in logs / the journal
    except Exception:
        pass
    ap = argparse.ArgumentParser(description='Zenith Ops desktop launcher')
    ap.add_argument('--port', type=int, default=8890)
    ap.add_argument('--no-browser', action='store_true')
    ap.add_argument('--safe-graphics', action='store_true', help='open the window without GPU acceleration (close other Zenith Ops windows first)')
    a = ap.parse_args()
    if not WWW:
        sys.exit('www/ folder not found next to this script')
    srv, port = None, a.port
    for port in range(a.port, a.port + 20):
        try:
            srv = Server(('127.0.0.1', port), Handler)
            break
        except OSError:
            state = already_running(port)
            if state == 'freed':  # the older launcher stepped aside: take its port (keeps your saved settings, which belong to the port)
                try:
                    srv = Server(('127.0.0.1', port), Handler)
                    print(f'Replaced an older Zenith Ops on port {port}')
                    break
                except OSError:
                    state = 'other'
            if state == 'same':  # this Zenith Ops is already serving here: just open another window
                url = f'http://127.0.0.1:{port}/'
                print(f'Zenith Ops is already running at {url}')
                if not a.no_browser:
                    print('Opened in', open_window(url, a.safe_graphics))
                return
            if state == 'other':
                print(f'Another Zenith Ops (older copy or other folder) is still running on port {port}; starting {VERSION} on {port + 1}')
            else:
                print(f'Port {port} is busy, trying {port + 1}')
    if srv is None:
        sys.exit('No free port found; try --port 9100')
    url = f'http://127.0.0.1:{port}/'
    print(f'Zenith Ops {VERSION} running at {url}  (Ctrl+C to stop)')
    if not a.no_browser:
        threading.Timer(0.6, lambda: print('Opened in', open_window(url, a.safe_graphics))).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == '__main__':
    main()
