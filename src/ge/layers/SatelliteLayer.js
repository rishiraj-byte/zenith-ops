const satellite = window.satellite;
import { API_URLS, POLL_INTERVALS } from '../constants/dataSources.js';
import { getSatelliteLiveView, getSatellitePriorityScore } from '../constants/satelliteLiveViews.js';
import { isSharedCacheFresh } from '../services/sharedRuntimeCache.js';
import { readLayerCache, writeLayerCache } from '../utils/layerCache.js';
import { fetchJsonWithPolicy } from '../utils/network.js';

export const PAGE_SIZE = 100;
export const MAX_FETCH_PAGES = 120; // up to ~12,000 records from fallback API
export const PAGE_FETCH_CONCURRENCY = 6;
export const MAX_RENDERED_SATELLITES = 12000;
export const SATELLITE_CACHE_KEY = 'satellite-tle-records-v2';
export const SATELLITE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

export const FALLBACK_TLE = `ISS (ZARYA)
1 25544U 98067A   24068.31846065  .00017169  00000+0  31416-3 0  9997
2 25544  51.6406   9.2062 0005705  72.1866  33.9189 15.49883492443026
HST
1 20580U 90037B   24068.27218384  .00003290  00000+0  16259-3 0  9991
2 20580  28.4694 207.2185 0002448  91.1354  30.8351 15.00052309489568
NOAA 19
1 33591U 09005A   24068.45524317  .00000114  00000+0  10065-3 0  9997
2 33591  99.1672  46.8524 0014282 259.9571  99.9880 14.12871373778526
STARLINK-1007
1 44713U 19074A   24068.41666667  .00000000  00000+0  00000+0 0  9990
2 44713  53.0500  10.0000 0001000   0.0000   0.0000 15.06000000000000`;

export function normalizeRawTleRecord(item = {}) {
    const line1 = String(item.line1 || '').trim();
    const line2 = String(item.line2 || '').trim();
    if (!line1.startsWith('1 ') || !line2.startsWith('2 ')) return null;

    const id = String(item.satelliteId || item.NORAD_CAT_ID || line1.slice(2, 7).trim() || 'UNKNOWN');
    return {
        id,
        name: String(item.name || item.OBJECT_NAME || `SAT-${id}`).trim(),
        line1,
        line2,
    };
}

export function hydrateTleRecords(rawRecords = []) {
    const records = [];
    for (const rawRecord of rawRecords) {
        if (!rawRecord?.line1 || !rawRecord?.line2) continue;
        try {
            const satrec = satellite.twoline2satrec(rawRecord.line1, rawRecord.line2);
            if (!satrec || !satrec.satnum) continue;
            records.push({
                id: String(rawRecord.id || satrec.satnum),
                name: rawRecord.name || `SAT-${satrec.satnum}`,
                satrec,
                liveView: getSatelliteLiveView(rawRecord.name),
            });
        } catch (err) {
            // Skip invalid rows.
        }
    }

    return records.sort((a, b) => {
        const scoreDiff = getSatellitePriorityScore(b.name) - getSatellitePriorityScore(a.name);
        if (scoreDiff !== 0) return scoreDiff;
        return String(a.name || '').localeCompare(String(b.name || ''));
    });
}

export function parseTleTextLoose(text) {
    const rawRecords = [];
    const lines = String(text || '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);

    let pendingName = '';

    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const nextLine = lines[i + 1]?.trim();
        if (line.startsWith('1 ') && nextLine?.startsWith('2 ')) {
            const rawRecord = normalizeRawTleRecord({
                name: pendingName || `SAT-${rawRecords.length + 1}`,
                line1: line,
                line2: nextLine,
            });
            if (rawRecord) rawRecords.push(rawRecord);
            pendingName = '';
            i += 1;
            continue;
        }

        if (!/^Title:|^URL Source:|^Markdown Content:?$/i.test(line)) {
            pendingName = line;
        }
    }

    return rawRecords;
}

export function getTotalPages(view) {
    const last = view?.last;
    if (!last || typeof last !== 'string') return null;
    const match = last.match(/[?&]page=(\d+)/);
    return match ? Number(match[1]) : null;
}

export async function fetchTlePage(page, signal) {
    return fetchJsonWithPolicy(`${API_URLS.TLE_API_BASE}?page=${page}&page-size=${PAGE_SIZE}`, {
        signal,
        timeoutMs: 15000,
        retries: 1,
        circuitKey: `satellites:tle-api:page:${page}`,
    });
}

export async function fetchManifestFallback(signal) {
    return fetchJsonWithPolicy(API_URLS.SATELLITE_ACTIVE_MANIFEST, {
        signal,
        timeoutMs: 15000,
        retries: 1,
        circuitKey: 'satellites:manifest-fallback',
    });
}

export function createSatelliteIconDataUri() {
    const canvas = document.createElement('canvas');
    canvas.width = 24;
    canvas.height = 24;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.translate(12, 12);
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#f8fbff';
    ctx.fillStyle = '#ffaa00';

    // Main body
    ctx.fillRect(-3, -4, 6, 8);
    ctx.strokeRect(-3, -4, 6, 8);

    // Solar panels
    ctx.fillStyle = '#00b4ff';
    ctx.fillRect(-10, -3, 6, 6);
    ctx.strokeRect(-10, -3, 6, 6);
    ctx.fillRect(4, -3, 6, 6);
    ctx.strokeRect(4, -3, 6, 6);

    // Antenna
    ctx.beginPath();
    ctx.moveTo(0, 4);
    ctx.lineTo(0, 8.5);
    ctx.stroke();

    return canvas.toDataURL('image/png');
}

export function getSatelliteRenderBudget(activeShader, cameraHeightM) {
    const isGodMode = activeShader === 'GOD';
    if (cameraHeightM > 9000000) return isGodMode ? 1800 : 5000;
    if (cameraHeightM > 3000000) return isGodMode ? 3200 : 8500;
    return isGodMode ? 4800 : MAX_RENDERED_SATELLITES;
}
