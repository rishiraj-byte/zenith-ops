#!/usr/bin/env python3
"""Rebuild the Android APK without the Android SDK, when only the web app (assets/www) changed:
take a previously built APK, replace assets/www with the current www/, set versionCode/versionName in the binary
AndroidManifest.xml, zip-align, and sign with APK Signature Scheme v2 (minSdk 24 → v2 is all Android needs).

usage: ZOPS_KEY_PEM=key.pem ZOPS_CERT_PEM=cert.pem python3 -I tools/apk_asset_swap.py OLD.apk www/ NEW.apk VERSION_CODE VERSION_NAME
ZOPS_DEX=classes.dex also replaces the compiled Java, ZOPS_RES=android/app/src/main/res the launcher icons.
(The key and certificate come from android/keys/zenithops.jks; never commit them.)"""
import hashlib, io, os, struct, sys, zipfile
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography import x509

old_apk, www, out_apk, vcode, vname = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), sys.argv[5]

# ── 1. binary AndroidManifest.xml: versionCode (int attribute) + versionName (string in the pool, same length) ──
def patch_manifest(m):
    m = bytearray(m)
    sp = 8; assert struct.unpack_from('<HHI', m, sp)[0] == 0x0001, 'no string pool'
    _, hsz, csz = struct.unpack_from('<HHI', m, sp); count, _, flags, s_start, _ = struct.unpack_from('<IIIII', m, sp + 8)
    utf8 = bool(flags & 0x100); offs = struct.unpack_from('<%dI' % count, m, sp + hsz)
    def string(i):
        p = sp + s_start + offs[i]
        if utf8:
            n = m[p + 1] if m[p] < 0x80 else None; assert n is not None; ln = m[p + 1]; q = p + 2
            return m[q:q + ln].decode('utf-8'), q, 'u8'
        ln = struct.unpack_from('<H', m, p)[0]; return m[p + 2:p + 2 + ln * 2].decode('utf-16le'), p + 2, 'u16'
    names = [string(i)[0] for i in range(count)]
    p = sp + csz; done = set()
    while p < len(m):
        typ, h, size = struct.unpack_from('<HHI', m, p)
        if typ == 0x0102:  # start element
            name_i = struct.unpack_from('<I', m, p + 20)[0]
            if names[name_i] == 'manifest':
                a_start, a_size, a_count = struct.unpack_from('<HHH', m, p + 24)
                for k in range(a_count):
                    a = p + 16 + a_start + k * a_size
                    an = names[struct.unpack_from('<I', m, a + 4)[0]]
                    raw = struct.unpack_from('<I', m, a + 8)[0]; dtype = m[a + 15]
                    if an == 'versionCode':
                        assert dtype == 0x10; struct.pack_into('<I', m, a + 16, vcode); done.add(an)
                    elif an == 'versionName':
                        old, q, enc = string(raw); assert len(old) == len(vname), f'versionName {old!r} → {vname!r} must keep its length'
                        new = vname.encode('utf-8' if enc == 'u8' else 'utf-16le'); m[q:q + len(new)] = new
                        if dtype == 0x03: done.add(an)
                break
        p += size
    assert done == {'versionCode', 'versionName'}, done
    return bytes(m)

# ── 2. new zip: original entries in order, assets/www replaced, old signature files dropped ──
src = zipfile.ZipFile(old_apk)
files = {}
for root, _, fs in os.walk(www):
    for f in fs:
        if f.endswith('.map'): continue
        full = os.path.join(root, f); files['assets/www/' + os.path.relpath(full, www).replace(os.sep, '/')] = full
buf = io.BytesIO(); out = zipfile.ZipFile(buf, 'w')
def add(name, data, stored):
    zi = zipfile.ZipInfo(name, date_time=(2026, 12, 23, 0, 0, 0)); zi.compress_type = zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED
    zi.create_system = 0; zi.external_attr = 0; out.writestr(zi, data, compresslevel=9 if not stored else None)
for zi in src.infolist():
    n = zi.filename
    if n.startswith('META-INF/') or n.startswith('assets/www/'): continue
    data = src.read(n)
    if n == 'AndroidManifest.xml': data = patch_manifest(data)
    if n == 'classes.dex' and os.environ.get('ZOPS_DEX'): data = open(os.environ['ZOPS_DEX'], 'rb').read()
    if n.endswith('/ic_launcher.png') and os.environ.get('ZOPS_RES'): data = open(os.path.join(os.environ['ZOPS_RES'], n.split('/')[1].replace('-v4', ''), 'ic_launcher.png'), 'rb').read()
    add(n, data, zi.compress_type == zipfile.ZIP_STORED)
for n in sorted(files):
    with open(files[n], 'rb') as fh: add(n, fh.read(), n.endswith(('.png', '.jpg', '.webp')))
out.close()

# ── 3. zip-align: every stored entry's data starts on a 4-byte boundary (extra-field padding) ──
def align(data):
    z = zipfile.ZipFile(io.BytesIO(data)); res = io.BytesIO(); cd = []
    for zi in z.infolist():
        raw_off = zi.header_offset
        nlen, xlen = struct.unpack_from('<HH', data, raw_off + 26)
        hdr = bytearray(data[raw_off:raw_off + 30]); name = data[raw_off + 30:raw_off + 30 + nlen]
        body = data[raw_off + 30 + nlen + xlen: raw_off + 30 + nlen + xlen + zi.compress_size]
        off = res.tell(); extra = b''
        if zi.compress_type == zipfile.ZIP_STORED:
            pad = (-(off + 30 + nlen)) % 4; extra = b'\0' * pad
        struct.pack_into('<H', hdr, 28, len(extra)); res.write(hdr + name + extra + body); cd.append((zi, off))
    cd_off = res.tell()
    # rebuild the central directory from the original one, fixing local-header offsets
    e = data.rfind(b'PK\x05\x06'); n_ent, cd_size, cd_start = struct.unpack_from('<HII', data, e + 10)
    p = cd_start; i = 0; newcd = io.BytesIO()
    while i < n_ent:
        nlen, xlen, clen = struct.unpack_from('<HHH', data, p + 28)
        rec = bytearray(data[p:p + 46 + nlen + xlen + clen]); struct.pack_into('<I', rec, 42, cd[i][1]); newcd.write(rec)
        p += 46 + nlen + xlen + clen; i += 1
    cdb = newcd.getvalue(); res.write(cdb)
    eocd = bytearray(data[e:e + 22]); struct.pack_into('<II', eocd, 12, len(cdb), cd_off); res.write(eocd)
    return res.getvalue()
apk = align(buf.getvalue())

# ── 4. APK Signature Scheme v2 (source.android.com/docs/security/features/apksigning/v2) ──
key = serialization.load_pem_private_key(open(os.environ['ZOPS_KEY_PEM'], 'rb').read(), None)
cert = x509.load_pem_x509_certificate(open(os.environ['ZOPS_CERT_PEM'], 'rb').read())
lp = lambda b: struct.pack('<I', len(b)) + b
e = apk.rfind(b'PK\x05\x06'); cd_size, cd_off = struct.unpack_from('<II', apk, e + 12)
sec1, sec3, sec4 = apk[:cd_off], apk[cd_off:cd_off + cd_size], apk[e:]
def chunked(*secs):
    ds = []
    for s in secs:
        for i in range(0, len(s), 1 << 20):
            c = s[i:i + (1 << 20)]; ds.append(hashlib.sha256(b'\xa5' + struct.pack('<I', len(c)) + c).digest())
    return hashlib.sha256(b'\x5a' + struct.pack('<I', len(ds)) + b''.join(ds)).digest()
ALG = 0x0103  # RSASSA-PKCS1-v1_5 with SHA2-256
digest = chunked(sec1, sec3, sec4)
signed = lp(lp(struct.pack('<I', ALG) + lp(digest))) + lp(lp(cert.public_bytes(serialization.Encoding.DER))) + lp(b'')
sig = key.sign(signed, padding.PKCS1v15(), hashes.SHA256())
pub = cert.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
signer = lp(signed) + lp(lp(struct.pack('<I', ALG) + lp(sig))) + lp(pub)
v2 = lp(lp(signer))
pair = struct.pack('<Q', 4 + len(v2)) + struct.pack('<I', 0x7109871a) + v2
size = len(pair) + 8 + 16
block = struct.pack('<Q', size) + pair + struct.pack('<Q', size) + b'APK Sig Block 42'
eocd = bytearray(sec4); struct.pack_into('<I', eocd, 16, cd_off + len(block))
open(out_apk, 'wb').write(sec1 + block + sec3 + bytes(eocd))
print(f'{out_apk}: {os.path.getsize(out_apk):,} bytes · versionCode {vcode} · versionName {vname} · v2-signed by {cert.fingerprint(hashes.SHA256()).hex()}')
