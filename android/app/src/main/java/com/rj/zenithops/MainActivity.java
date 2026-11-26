package com.rj.zenithops;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanRecord;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.os.ParcelUuid;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.WindowManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.util.Iterator;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Zenith Ops - WebView shell.
 * The web app is served from https://appassets.androidplatform.net/ (a secure origin, so the
 * camera, GPS and Cache Storage work). ZNative.fetch() gives the page CORS-free HTTP for the
 * allow-listed feed hosts; ZNative.ai() relays assistant requests (Zadien / Ollama) to local hosts only.
 */
public class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String START = "https://" + HOST + "/index.html";
    private static final int REQ_PERMS = 41;
    private static final int MAX_BYTES = 40 * 1024 * 1024;
    private static final int REQ_BLE = 42;
    // ASTM F3411 / ASD-STAN Remote ID over Bluetooth: 16-bit service data UUID 0xFFFA, app code 0x0D
    private static final ParcelUuid RID_UUID = new ParcelUuid(UUID.fromString("0000fffa-0000-1000-8000-00805f9b34fb"));
    private static final Set<String> ALLOWED = new HashSet<>(Arrays.asList(
            "celestrak.org", "api.adsb.lol", "earthquake.usgs.gov",
            "eonet.gsfc.nasa.gov", "www.gdacs.org", "gdacs.org", "api.gdeltproject.org", "cdn.jsdelivr.net",
            "opensky-network.org", "tle.ivanstanojevic.me", "service.iris.edu", "raw.githubusercontent.com", "api.open-meteo.com",
            "air-quality-api.open-meteo.com", "msi.nga.mil", "www.ndbc.noaa.gov", "volcano.si.edu", "services.swpc.noaa.gov",
            "aviationweather.gov", "firms.modaps.eosdis.nasa.gov", "api.weather.gov", "ornl.opendatasoft.com", "query.wikidata.org",
            "services.arcgis.com", "overpass-api.de", "cwwp2.dot.ca.gov", "511on.ca", "511.alberta.ca",
            "api.tfl.gov.uk", "hn.algolia.com", "en.wikipedia.org", "commons.wikimedia.org", "ll.thespacedevs.com",
            "ssd-api.jpl.nasa.gov", "api.adsbdb.com", "api.rainviewer.com", "api.allorigins.win", "r.jina.ai",
            "overpass.kumi.systems", "content.guardianapis.com", "www.googleapis.com",
            "nominatim.openstreetmap.org", "geocoding-api.open-meteo.com", "tie.digitraffic.fi", "api.data.gov.sg", "opendata.adsb.fi",
            "overpass.private.coffee", "maps.mail.ru", "tamkin3.eps.harvard.edu", "www.cbat.eps.harvard.edu"));
    private static final Map<String, String> MIME = new HashMap<>();
    static {
        MIME.put("html", "text/html"); MIME.put("js", "application/javascript"); MIME.put("css", "text/css");
        MIME.put("json", "application/json"); MIME.put("svg", "image/svg+xml"); MIME.put("png", "image/png");
        MIME.put("jpg", "image/jpeg"); MIME.put("webmanifest", "application/manifest+json"); MIME.put("map", "application/json");
    }

    private WebView web;
    private final ExecutorService pool = Executors.newFixedThreadPool(4);
    private final ExecutorService aiPool = Executors.newFixedThreadPool(2); // assistant calls can take minutes: keep them off the feed threads
    private static final int AI_MAX = 4 * 1024 * 1024;
    private final Handler main = new Handler(Looper.getMainLooper());
    private PermissionRequest pendingCam;
    private GeolocationPermissions.Callback pendingGeoCb;
    private String pendingGeoOrigin;
    private BluetoothLeScanner bleScanner;
    private boolean ridWanted = false, ridRunning = false;

    private final ScanCallback ridCallback = new ScanCallback() {
        @Override
        public void onScanResult(int callbackType, ScanResult r) { forwardRid(r); }

        @Override
        public void onBatchScanResults(List<ScanResult> results) { for (ScanResult r : results) forwardRid(r); }

        @Override
        public void onScanFailed(int errorCode) { ridRunning = false; ridStatus("error: BLE scan failed (" + errorCode + ")"); }
    };

    private static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder(b.length * 2);
        for (byte x : b) { sb.append(Character.forDigit((x >> 4) & 0xF, 16)); sb.append(Character.forDigit(x & 0xF, 16)); }
        return sb.toString();
    }

    private void forwardRid(ScanResult r) {
        ScanRecord rec = r.getScanRecord();
        if (rec == null) return;
        byte[] sd = rec.getServiceData(RID_UUID);
        if (sd == null || sd.length < 27) return;
        final String js = "window.__zRid&&window.__zRid(" + JSONObject.quote(r.getDevice().getAddress()) + "," + r.getRssi() + ",'" + hex(sd) + "')";
        main.post(new Runnable() {
            @Override
            public void run() { if (web != null) web.evaluateJavascript(js, null); }
        });
    }

    private void ridStatus(String msg) {
        final String js = "window.__zRidStatus&&window.__zRidStatus(" + JSONObject.quote(msg) + ")";
        main.post(new Runnable() {
            @Override
            public void run() { if (web != null) web.evaluateJavascript(js, null); }
        });
    }

    private String[] blePerms() {
        if (Build.VERSION.SDK_INT >= 31) return new String[]{Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.ACCESS_FINE_LOCATION};
        return new String[]{Manifest.permission.ACCESS_FINE_LOCATION};
    }

    private boolean hasBlePerms() {
        for (String p : blePerms()) if (!has(p)) return false;
        return true;
    }

    private void startRid() {
        if (ridRunning) return;
        if (!hasBlePerms()) {
            if (Build.VERSION.SDK_INT >= 23) requestPermissions(blePerms(), REQ_BLE);
            ridStatus("waiting for Bluetooth/location permission");
            return;
        }
        BluetoothManager bm = (BluetoothManager) getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter ad = bm == null ? null : bm.getAdapter();
        if (ad == null) { ridStatus("error: this device has no Bluetooth"); return; }
        try {
            if (!ad.isEnabled()) { ridStatus("error: Bluetooth is off - turn it on"); return; }
            bleScanner = ad.getBluetoothLeScanner();
            if (bleScanner == null) { ridStatus("error: Bluetooth LE scanner unavailable"); return; }
            List<ScanFilter> filters = new ArrayList<>();
            filters.add(new ScanFilter.Builder().setServiceData(RID_UUID, new byte[]{0x0D}, new byte[]{(byte) 0xFF}).build());
            ScanSettings.Builder sb = new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY);
            boolean ext = Build.VERSION.SDK_INT >= 26 && ad.isLeExtendedAdvertisingSupported();
            if (ext) { sb.setLegacy(false); sb.setPhy(ScanSettings.PHY_LE_ALL_SUPPORTED); }
            bleScanner.startScan(filters, sb.build(), ridCallback);
            ridRunning = true;
            ridStatus("scanning" + (ext && ad.isLeCodedPhySupported() ? " (Bluetooth 4 + 5 long range)" : " (Bluetooth 4 legacy)"));
        } catch (SecurityException e) {
            ridStatus("error: Bluetooth permission denied");
        }
    }

    private void stopRid() {
        if (!ridRunning || bleScanner == null) { ridRunning = false; return; }
        try { bleScanner.stopScan(ridCallback); } catch (Exception ignored) { }
        ridRunning = false;
    }

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        // lets you inspect the app from a PC: USB debugging on, then chrome://inspect in Chrome. Turn off before a Play Store release.
        WebView.setWebContentsDebuggingEnabled(true);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 21) getWindow().setStatusBarColor(Color.BLACK);
        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setGeolocationEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportMultipleWindows(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);

        web.addJavascriptInterface(new Bridge(), "ZNative");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!HOST.equals(u.getHost())) return null;
                return asset(u.getPath());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (HOST.equals(u.getHost())) return false;
                if (!req.isForMainFrame()) return false; // let embedded players (YouTube, Windy) load inside the app
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        boolean wantsCam = Arrays.asList(request.getResources()).contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE);
                        if (!wantsCam) { request.deny(); return; }
                        if (has(Manifest.permission.CAMERA)) request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                        else { pendingCam = request; ask(); }
                    }
                });
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback cb) {
                if (has(Manifest.permission.ACCESS_FINE_LOCATION) || has(Manifest.permission.ACCESS_COARSE_LOCATION)) cb.invoke(origin, true, false);
                else { pendingGeoOrigin = origin; pendingGeoCb = cb; ask(); }
            }
        });

        ask();
        if (b == null || web.restoreState(b) == null) web.loadUrl(START);
    }

    private boolean has(String p) {
        return Build.VERSION.SDK_INT < 23 || checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED;
    }

    private void ask() {
        if (Build.VERSION.SDK_INT < 23) return;
        if (!has(Manifest.permission.CAMERA) || !has(Manifest.permission.ACCESS_FINE_LOCATION)) {
            requestPermissions(new String[]{Manifest.permission.CAMERA, Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_PERMS);
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        if (code == REQ_BLE) {
            if (hasBlePerms()) { if (ridWanted) startRid(); } else ridStatus("error: Bluetooth permission denied");
            return;
        }
        if (code != REQ_PERMS) return;
        if (pendingCam != null) {
            if (has(Manifest.permission.CAMERA)) pendingCam.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
            else pendingCam.deny();
            pendingCam = null;
        }
        if (pendingGeoCb != null) {
            boolean ok = has(Manifest.permission.ACCESS_FINE_LOCATION) || has(Manifest.permission.ACCESS_COARSE_LOCATION);
            pendingGeoCb.invoke(pendingGeoOrigin, ok, false);
            pendingGeoCb = null;
        }
    }

    private WebResourceResponse asset(String path) {
        if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
        if (path.contains("..")) return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", new HashMap<String, String>(), null);
        String ext = path.substring(path.lastIndexOf('.') + 1).toLowerCase();
        String mime = MIME.containsKey(ext) ? MIME.get(ext) : "application/octet-stream";
        try {
            InputStream in = getAssets().open("www" + path);
            Map<String, String> h = new HashMap<>();
            h.put("Cache-Control", "no-cache");
            return new WebResourceResponse(mime, mime.startsWith("text") || mime.contains("javascript") || mime.contains("json") ? "utf-8" : null, 200, "OK", h, in);
        } catch (IOException e) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", new HashMap<String, String>(), null);
        }
    }

    /** CORS-free HTTP for allow-listed hosts. Result comes back via window.__znCb(id, status, body). */
    private class Bridge {
        @JavascriptInterface
        public void startRemoteId() {
            main.post(new Runnable() {
                @Override
                public void run() { ridWanted = true; startRid(); }
            });
        }

        @JavascriptInterface
        public void stopRemoteId() {
            main.post(new Runnable() {
                @Override
                public void run() { ridWanted = false; stopRid(); }
            });
        }

        @JavascriptInterface
        public void fetch(final String id, final String url) {
            pool.execute(new Runnable() {
              @Override
              public void run() {
                int status = 0;
                String body = "";
                HttpURLConnection c = null;
                try {
                    URL u = new URL(url);
                    if (!("https".equals(u.getProtocol()) || "http".equals(u.getProtocol())) || !ALLOWED.contains(u.getHost())) {
                        status = 403; body = "host not allowed";
                    } else {
                        c = (HttpURLConnection) u.openConnection();
                        c.setConnectTimeout(20000);
                        c.setReadTimeout(30000);
                        c.setRequestProperty("User-Agent", "ZenithOps/5.1 (Android; personal use)");
                        c.setInstanceFollowRedirects(true);
                        status = c.getResponseCode();
                        InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
                        if (in != null) {
                            ByteArrayOutputStream out = new ByteArrayOutputStream();
                            byte[] buf = new byte[16384];
                            int n, total = 0;
                            while ((n = in.read(buf)) > 0) {
                                total += n;
                                if (total > MAX_BYTES) { status = 502; break; }
                                out.write(buf, 0, n);
                            }
                            in.close();
                            body = out.toString("UTF-8");
                        }
                    }
                } catch (Exception e) {
                    status = 599; body = e.getClass().getSimpleName();
                } finally {
                    if (c != null) c.disconnect();
                }
                final String js = "window.__znCb(" + JSONObject.quote(id) + "," + status + "," + JSONObject.quote(body) + ")";
                main.post(new Runnable() {
                    @Override
                    public void run() { if (web != null) web.evaluateJavascript(js, null); }
                });
              }
            });
        }
        /** Zadien / Ollama: one JSON request to a host on this phone, the home network or Tailscale only. */
        @JavascriptInterface
        public void ai(final String id, final String url, final String method, final String body, final String headersJson, final int timeoutMs) {
            aiPool.execute(new Runnable() {
              @Override
              public void run() {
                int status = 0;
                String out = "";
                HttpURLConnection c = null;
                try {
                    URL u = new URL(url);
                    String m = "POST".equalsIgnoreCase(method) ? "POST" : "GET";
                    if (!("https".equals(u.getProtocol()) || "http".equals(u.getProtocol())) || !localAiHost(u.getHost())) {
                        status = 403; out = "only addresses on this phone, your home network or Tailscale are allowed";
                    } else {
                        c = (HttpURLConnection) u.openConnection();
                        c.setConnectTimeout(8000);
                        c.setReadTimeout(Math.max(3000, Math.min(timeoutMs, 300000)));
                        c.setRequestMethod(m);
                        c.setRequestProperty("User-Agent", "ZenithOps/5.1 (Android; personal use)");
                        c.setRequestProperty("Accept", "application/json, text/plain, */*");
                        if (headersJson != null && headersJson.length() > 0) {
                            JSONObject h = new JSONObject(headersJson);
                            Iterator<String> keys = h.keys();
                            while (keys.hasNext()) {
                                String k = keys.next(), kl = k.toLowerCase();
                                if (kl.equals("authorization") || kl.equals("content-type") || kl.equals("accept") || kl.equals("x-api-key") || kl.startsWith("x-zadien"))
                                    c.setRequestProperty(k, h.optString(k));
                            }
                        }
                        if ("POST".equals(m)) {
                            byte[] data = (body == null ? "" : body).getBytes("UTF-8");
                            c.setDoOutput(true);
                            c.setFixedLengthStreamingMode(data.length);
                            OutputStream os = c.getOutputStream();
                            os.write(data);
                            os.close();
                        }
                        status = c.getResponseCode();
                        InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
                        if (in != null) {
                            ByteArrayOutputStream bo = new ByteArrayOutputStream();
                            byte[] buf = new byte[16384];
                            int n, total = 0;
                            while ((n = in.read(buf)) > 0) {
                                total += n;
                                if (total > AI_MAX) { status = 502; break; }
                                bo.write(buf, 0, n);
                            }
                            in.close();
                            out = bo.toString("UTF-8");
                        }
                    }
                } catch (java.net.SocketTimeoutException e) {
                    status = 0; out = "no answer in time";
                } catch (java.net.ConnectException e) {
                    status = 0; out = "not reachable (connection refused: is the server running?)";
                } catch (Exception e) {
                    status = 0; out = "not reachable (" + e.getClass().getSimpleName() + ")";
                } finally {
                    if (c != null) c.disconnect();
                }
                final String js = "window.__znAiCb(" + JSONObject.quote(id) + "," + status + "," + JSONObject.quote(out) + ")";
                main.post(new Runnable() {
                    @Override
                    public void run() { if (web != null) web.evaluateJavascript(js, null); }
                });
              }
            });
        }
    }

    /** Local only: the name must look local and every address it resolves to must be loopback, private, link-local or Tailscale. */
    static boolean localAiHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase().replace("[", "").replace("]", "");
        if (h.isEmpty()) return false;
        boolean literal = h.matches("[0-9.]+") || h.contains(":");
        if (!literal && !(h.equals("localhost") || !h.contains(".") || h.endsWith(".ts.net") || h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".home.arpa") || h.endsWith(".internal"))) return false;
        try {
            InetAddress[] all = InetAddress.getAllByName(h);
            if (all.length == 0) return false;
            for (InetAddress a : all) if (!privateAddr(a)) return false;
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    static boolean privateAddr(InetAddress a) {
        if (a.isLoopbackAddress() || a.isSiteLocalAddress() || a.isLinkLocalAddress()) return true;
        byte[] b = a.getAddress();
        if (b.length == 4) return (b[0] & 0xff) == 100 && (b[1] & 0xc0) == 64;   // 100.64.0.0/10 (Tailscale)
        return b.length == 16 && (b[0] & 0xfe) == 0xfc;                          // fc00::/7 unique-local (Tailscale fd7a:115c:a1e0::/48)
    }

    @Override
    protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }

    @Override
    protected void onPause() { super.onPause(); web.onPause(); stopRid(); }

    @Override
    protected void onResume() { super.onResume(); web.onResume(); if (ridWanted) startRid(); }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(function(){var c=document.querySelector('.drawer.open .close');if(c){c.click();return 1}if(window.ZOPS&&window.ZOPS.S.sel){window.ZOPS.select(null);return 1}return 0})()",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String v) { if (!"1".equals(v)) MainActivity.super.onBackPressed(); }
                });
    }

    @Override
    protected void onDestroy() {
        stopRid();
        pool.shutdownNow();
        if (web != null) { web.destroy(); web = null; }
        super.onDestroy();
    }
}
