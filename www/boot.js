/* Zenith Ops start-up + online updates. This file ships with the installer and is never replaced by an online update.
   It starts the newest VERIFIED version: the bundled one, or an online update that src/update.js downloaded.
   An update runs only if its manifest carries a valid RSA signature and every code file matches its SHA-256.
   A version that fails to start is dropped and the previous one is used. */
(function () {
  'use strict';
  var API = 1, KEY = 'zops.upd', CACHE = 'zops-ota-v1';
  var PUB = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA3RmDSqIbB+8lJMqeMSggf2xh6qjNd/mjBOa+3zA6H7hzsUrT2BQ0TpIjVoq2bX+eVlb4uFZThg5gfA5XSOPq+uSw56TlBx5PZXhSsUBzKSdBThtNlq20mB2HA6Us4OFKLJsSgIxSymJ1cOCTBMG/f5xgdZ95NELDKIMjGaJo78a1iJ76lQMrA+AqKMJUKBwZPe0iHaLA2T25i0qQYt5ljrByaNAUP5AKcoK12HZGg/j/dNKI0LUHlkTVp4yUZh8GuZm8QwdjJCTZP5jZce9PkUt0aOvBI/BnsBAzJ4zW4DgNJ5dg/2xiWqJ6shdxNob5P3IVFaiaaopNAMkd9bdTnwIDAQAB';
  var hex = function (buf) { return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join(''); };
  var bytes = function (b64) { return Uint8Array.from(atob(b64), function (c) { return c.charCodeAt(0); }); };
  var sha = async function (buf) { return hex(await crypto.subtle.digest('SHA-256', buf)); };
  var read = function () { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } };
  var write = function (st) { localStorage.setItem(KEY, JSON.stringify(st)); };
  var cacheKey = function (h) { return new Request('/__ota/' + h); };

  // signed manifest text → its content, or an error
  async function verify(m) {
    var k = await crypto.subtle.importKey('spki', bytes(PUB), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', k, bytes(m.sig), new TextEncoder().encode(m.payload)))) throw new Error('update signature is not valid');
    var p = JSON.parse(m.payload);
    if (p.app !== 'zenith-ops' || !Number.isInteger(p.code) || !p.files || !/^v[0-9]+(\.[0-9]+){1,3}$/.test(p.ref)) throw new Error('update manifest is not valid');
    for (var f in p.files) if (!/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_.-]+)*(\.[A-Za-z0-9_.-]+)?$/.test(f) || f.indexOf('..') >= 0 || !/^[0-9a-f]{64}$/.test(p.files[f].h)) throw new Error('update manifest is not valid');
    return p;
  }
  // drop the active update (it failed to start) and go back to the one before it
  function rollback(why) {
    var st = read(); if (!st.active) return;
    st.bad = (st.bad || []).concat(st.active.code).slice(-20);
    st.rolledBack = { version: st.active.version, why: String(why).slice(0, 160), t: Date.now() };
    st.active = st.prev || null; st.prev = null;
    write(st);
  }
  var B = window.ZOPS_BOOT = { api: API, KEY: KEY, CACHE: CACHE, verify: verify, sha: sha, read: read, write: write, cacheKey: cacheKey, rollback: rollback, source: 'bundled', version: '', code: 0, bundled: null };

  function script(src) {
    return new Promise(function (ok, no) {
      var s = document.createElement('script'); s.src = src; s.async = false;
      s.onload = ok; s.onerror = function () { no(new Error('could not load ' + src.split('/').pop())); };
      document.body.appendChild(s);
    });
  }
  var scriptsOf = function (doc) { return doc.querySelector('meta[name="zops-scripts"]').content.trim().split(/\s+/); };
  async function run(list, urlOf) {
    await Promise.all(list.map(function (f) { return script(urlOf(f)); }));
    if (B.bundled.addon && /^[a-z]+\.js$/.test(B.bundled.addon)) script(B.bundled.addon).catch(function (e) { console.error(e); }); // optional, part of the installer (none in the public build)
  }

  async function prepare(active) {           // everything is checked before anything on the page changes
    var p = await verify(active), cache = await caches.open(CACHE), text = {};
    var changed = function (f) { return p.files[f] && p.files[f].h !== (B.bundled.files[f] || {}).h; };
    var load = async function (f) {
      if (!changed(f)) return;
      var r = await cache.match(cacheKey(p.files[f].h)); if (!r) throw new Error(f + ' is missing from the download');
      var buf = await r.arrayBuffer(); if (await sha(buf) !== p.files[f].h) throw new Error(f + ' is damaged');
      text[f] = new TextDecoder().decode(buf);
    };
    await load('index.html'); await load('style.css');
    var doc = text['index.html'] ? new DOMParser().parseFromString(text['index.html'], 'text/html') : document;
    var list = scriptsOf(doc); await Promise.all(list.map(load));
    return { p: p, cache: cache, text: text, doc: doc, list: list, changed: changed };
  }
  function apply(u) {
    B.source = 'online'; B.version = u.p.version; B.code = u.p.code;
    if (u.text['style.css']) { var st = document.createElement('style'); st.textContent = u.text['style.css']; document.querySelector('link[rel="stylesheet"]').replaceWith(st); }
    if (u.doc !== document) { document.body.innerHTML = u.doc.body.innerHTML; Array.from(u.doc.body.attributes).forEach(function (a) { document.body.setAttribute(a.name, a.value); }); }
    var orig = window.fetch.bind(window), base = new URL('./', location.href).href;   // bundled data files that the update changed
    window.fetch = async function (input, init) {
      var url = typeof input === 'string' || input instanceof URL ? new URL(input, location.href) : null;
      if (url && url.href.indexOf(base) === 0 && !url.search) {
        var f = url.href.slice(base.length);
        if (u.changed(f)) { var r = await u.cache.match(cacheKey(u.p.files[f].h)); if (r) return r; }
      }
      return orig(input, init);
    };
    return run(u.list, function (f) { return u.text[f] ? URL.createObjectURL(new Blob([u.text[f]], { type: 'text/javascript' })) : f; });
  }

  (async function () {
    try { B.bundled = await (await fetch('version.json')).json(); } catch (e) { B.bundled = { version: '?', code: 0, files: {} }; }
    B.version = B.bundled.version; B.code = B.bundled.code;
    var u = null;
    for (var i = 0; i < 2 && !u; i++) {                                    // the active update, then the one before it
      var st = read(); if (!st.active) break;
      if (st.active.code <= B.bundled.code) { st.active = st.prev = null; write(st); break; }   // a newer installer was installed
      if (!st.active.ok && (st.active.tries || 0) >= 3) { rollback('did not finish starting 3 times'); continue; }
      if (!st.active.ok) { st.active.tries = (st.active.tries || 0) + 1; write(st); }
      try { u = await prepare(st.active); } catch (e) { rollback(e.message); }
    }
    if (!u) return run(scriptsOf(document), function (f) { return f; });
    try { await apply(u); if (!window.ZOPS) await new Promise(function (r) { setTimeout(r, 15000); }); if (!window.ZOPS) throw new Error('the app did not start'); }
    catch (e) { rollback(e.message); location.reload(); }
  })();
})();
