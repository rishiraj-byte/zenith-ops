#!/usr/bin/env python3
"""Prepare an online update for every installed Zenith Ops (5.4.0 or later). Two steps, because the signed manifest names the
exact commit that holds the files:

  python3 tools/publish_update.py 5.4.1 15                 # 1. writes www/version.json
  git add -A && git commit -m "5.4.1: what changed"
  ZOPS_KEY_PEM=key.pem python3 tools/publish_update.py 5.4.1 15 "What changed" "Another change"      # 2. signs update/latest.json
  git add update && git commit -m "Publish 5.4.1" && git push origin main

CODE must go up every time. The key is the APK signing key (android/keys/zenithops.jks): never commit it.
boot.js, version.json, fonts, icons and licence pages belong to the installer and are not updated online."""
import base64, datetime, hashlib, json, os, re, subprocess, sys
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'); WWW = os.path.join(ROOT, 'www')
version, code, notes = sys.argv[1], int(sys.argv[2]), sys.argv[3:]
assert re.fullmatch(r'\d+(\.\d+){1,3}', version), 'version like 5.4.1'
latest = os.path.join(ROOT, 'update', 'latest.json')
if os.path.exists(latest):
    old = json.loads(json.load(open(latest))['payload'])
    assert code > old['code'] or (code == old['code'] and version == old['version']), f"CODE must be above {old['code']} ({old['version']})"
files = {}
for d, _, fs in os.walk(WWW):
    for f in fs:
        rel = os.path.relpath(os.path.join(d, f), WWW).replace(os.sep, '/')
        if rel in ('index.html', 'style.css', 'app.js') or (rel.split('/')[0] in ('lib', 'data', 'manifests')):
            b = open(os.path.join(WWW, rel), 'rb').read(); files[rel] = {'h': hashlib.sha256(b).hexdigest(), 's': len(b)}
files = dict(sorted(files.items()))
json.dump({'app': 'zenith-ops', 'version': version, 'code': code, 'files': files}, open(os.path.join(WWW, 'version.json'), 'w'), indent=1)
print(f'www/version.json: {version} (build {code}), {len(files)} files')
if os.environ.get('ZOPS_KEY_PEM'):
    git = lambda *a: subprocess.run(['git', '-C', ROOT, *a], capture_output=True, text=True, check=True).stdout.strip()
    assert not git('status', '--porcelain', '--', 'www'), 'commit www/ first: the manifest names the commit that holds these files'
    ref = git('rev-parse', 'HEAD')
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding
    key = serialization.load_pem_private_key(open(os.environ['ZOPS_KEY_PEM'], 'rb').read(), None)
    pub = re.search(r"PUB = '([^']+)'", open(os.path.join(WWW, 'boot.js')).read()).group(1)
    assert base64.b64encode(key.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)).decode() == pub, 'this key does not match the one in www/boot.js: installed apps would refuse the update'
    payload = json.dumps({'app': 'zenith-ops', 'version': version, 'code': code, 'minBoot': 1, 'ref': ref, 'date': datetime.date.today().isoformat(), 'notes': notes, 'files': files}, ensure_ascii=False, separators=(',', ':'))
    sig = key.sign(payload.encode(), padding.PKCS1v15(), hashes.SHA256())
    os.makedirs(os.path.dirname(latest), exist_ok=True)
    json.dump({'payload': payload, 'sig': base64.b64encode(sig).decode()}, open(latest, 'w'), ensure_ascii=False, indent=1)
    print(f'update/latest.json: signed, commit {ref[:10]}')
