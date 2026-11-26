import { zfetch } from '../netshim.js';
const Cesium = { Color: { fromCssColorString: (c) => ({ css: c, withAlpha: (a) => ({ css: c, alpha: a }) }) }, Cartesian3: { fromDegrees: (lon, lat, h) => ({ lon, lat, h }) }, VerticalOrigin: { BOTTOM: 1, CENTER: 0 }, HorizontalOrigin: { CENTER: 0 } };
import { API_URLS, POLL_INTERVALS } from '../constants/dataSources.js';

export const REQUEST_TIMEOUT_MS = 15000;
export const MAX_STATIONS = 14000;

export const STATION_STYLE = {
    active: {
        pointColor: Cesium.Color.fromCssColorString('#22d3ee').withAlpha(0.95),
        outlineColor: Cesium.Color.fromCssColorString('#0f172a').withAlpha(0.95),
        pixelSize: 5,
        status: 'ACTIVE',
    },
    inactive: {
        pointColor: Cesium.Color.fromCssColorString('#64748b').withAlpha(0.75),
        outlineColor: Cesium.Color.fromCssColorString('#0f172a').withAlpha(0.95),
        pixelSize: 3,
        status: 'INACTIVE',
    },
};

export function toIsoOrNA(value) {
    if (!value) return 'N/A';
    const ts = Date.parse(String(value));
    return Number.isFinite(ts) ? new Date(ts).toISOString() : 'N/A';
}

export function buildIrisStationsQueryUrl() {
    return API_URLS.IRIS_STATIONS_TEXT;
}

export function parseStationRows(rawText) {
    const nowMs = Date.now();
    const lines = String(rawText || '')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'));

    const dedupByStation = new Map();

    for (const line of lines) {
        const cols = line.split('|').map((value) => value.trim());
        if (cols.length < 8) continue;

        const network = cols[0] || '';
        const station = cols[1] || '';
        const lat = Number.parseFloat(cols[2]);
        const lng = Number.parseFloat(cols[3]);
        const elevation = Number.parseFloat(cols[4]);
        const siteName = cols[5] || 'Unknown Station';
        const startTimeRaw = cols[6] || '';
        const endTimeRaw = cols[7] || '';

        if (!network || !station) continue;
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

        const startMs = Date.parse(startTimeRaw);
        const endMs = Date.parse(endTimeRaw);
        const isActive = !Number.isFinite(endMs) || endMs >= nowMs;
        const rank = (isActive ? 10_000_000_000_000 : 0) + (Number.isFinite(startMs) ? startMs : 0);

        const stationKey = `${network}.${station}`;
        const prev = dedupByStation.get(stationKey);
        if (prev && prev._rank > rank) {
            continue;
        }

        dedupByStation.set(stationKey, {
            id: stationKey,
            network,
            station,
            name: `${network}.${station}`,
            siteName,
            lat,
            lng,
            elevationMeters: Number.isFinite(elevation) ? elevation : 0,
            isActive,
            operationalStatus: isActive ? 'ACTIVE' : 'INACTIVE',
            startTime: toIsoOrNA(startTimeRaw),
            endTime: toIsoOrNA(endTimeRaw),
            source: 'IRIS FDSN Station Service',
            reference: 'https://service.iris.edu/fdsnws/station/1/',
            _rank: rank,
        });
    }

    return Array.from(dedupByStation.values())
        .sort((a, b) => {
            if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
            if (a.network !== b.network) return a.network.localeCompare(b.network);
            return a.station.localeCompare(b.station);
        })
        .slice(0, MAX_STATIONS)
        .map(({ _rank, ...station }) => station);
}

export async function fetchTextWithTimeout(url, timeoutMs = REQUEST_TIMEOUT_MS) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await zfetch(url, {
            signal: controller.signal,
            cache: 'no-store',
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.text();
    } finally {
        clearTimeout(timeoutId);
    }
}
