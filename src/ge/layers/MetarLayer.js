import { zfetch } from '../netshim.js';
import { API_URLS, POLL_INTERVALS } from '../constants/dataSources.js';

export const REQUEST_TIMEOUT_MS = 12000;
export const MAX_STATIONS = 2600;

export const METAR_BBOXES = [
    '-180,-90,-90,0',
    '-90,-90,0,0',
    '0,-90,90,0',
    '90,-90,180,0',
    '-180,0,-90,90',
    '-90,0,0,90',
    '0,0,90,90',
    '90,0,180,90',
];

export const FLIGHT_CATEGORY_STYLE = {
    LIFR: { color: '#ef4444', code: 'LR' },
    IFR: { color: '#f97316', code: 'IF' },
    MVFR: { color: '#eab308', code: 'MV' },
    VFR: { color: '#22c55e', code: 'VF' },
    UNKNOWN: { color: '#60a5fa', code: 'UK' },
};

export function resolveFlightCategory(value) {
    const raw = String(value || '').trim().toUpperCase();
    if (raw === 'LIFR') return 'LIFR';
    if (raw === 'IFR') return 'IFR';
    if (raw === 'MVFR') return 'MVFR';
    if (raw === 'VFR') return 'VFR';
    return 'UNKNOWN';
}

export function createMetarIcon(style) {
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, 32, 32);
    ctx.beginPath();
    ctx.arc(16, 16, 10.5, 0, Math.PI * 2);
    ctx.fillStyle = `${style.color}33`;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = style.color;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 8px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(style.code, 16, 16);

    return canvas.toDataURL('image/png');
}

export function toIsoFromEpochSeconds(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 'N/A';
    return new Date(num * 1000).toISOString();
}

export function toNullableNumber(value) {
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
}

export function formatValue(value, unit = '') {
    if (value === null || value === undefined || value === '') return 'N/A';
    if (typeof value === 'number') {
        return unit ? `${value} ${unit}` : String(value);
    }
    return String(value);
}

export function normalizeMetarRows(rows) {
    if (!Array.isArray(rows)) return [];
    const byStation = new Map();

    rows.forEach((row) => {
        const lat = toNullableNumber(row?.lat);
        const lon = toNullableNumber(row?.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

        const icao = String(row?.icaoId || '').trim().toUpperCase();
        if (!icao) return;

        const obsTime = Number(row?.obsTime);
        const category = resolveFlightCategory(row?.fltCat || row?.flight_category);
        const style = FLIGHT_CATEGORY_STYLE[category];
        const key = icao;

        const normalized = {
            id: key,
            name: row?.name || `METAR ${icao}`,
            icao,
            lat,
            lon,
            category,
            style,
            observed: toIsoFromEpochSeconds(obsTime),
            windDirection: formatValue(row?.wdir),
            windSpeed: formatValue(toNullableNumber(row?.wspd), 'kt'),
            windGust: formatValue(toNullableNumber(row?.wgst), 'kt'),
            visibility: formatValue(row?.visib),
            altimeter: formatValue(toNullableNumber(row?.altim), 'hPa'),
            temperature: formatValue(toNullableNumber(row?.temp), '°C'),
            dewPoint: formatValue(toNullableNumber(row?.dewp), '°C'),
            weather: formatValue(row?.wxString),
            cloudCover: formatValue(row?.cover),
            rawObservation: formatValue(row?.rawOb),
            source: 'NOAA / AviationWeather.gov METAR',
            reference: `https://aviationweather.gov/data/metar?ids=${encodeURIComponent(icao)}`,
            _obsEpoch: Number.isFinite(obsTime) ? obsTime : 0,
        };

        const existing = byStation.get(key);
        if (!existing || normalized._obsEpoch > existing._obsEpoch) {
            byStation.set(key, normalized);
        }
    });

    return Array.from(byStation.values())
        .sort((a, b) => b._obsEpoch - a._obsEpoch)
        .slice(0, MAX_STATIONS);
}

export function buildMetarUrl(bbox) {
    return `https://aviationweather.gov/api/data/metar?bbox=${bbox}&hours=2&format=json`;
}

export async function fetchJsonWithTimeout(url, timeoutMs = REQUEST_TIMEOUT_MS) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await zfetch(url, {
            signal: controller.signal,
            cache: 'no-store',
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const text = await response.text();
        if (!text) return [];
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && typeof parsed.contents === 'string') {
            return JSON.parse(parsed.contents);
        }
        return parsed;
    } finally {
        clearTimeout(timeoutId);
    }
}

export async function fetchMetarRegion(bbox) {
    const directUrl = buildMetarUrl(bbox);
    const candidateUrls = [
        directUrl,
        `${API_URLS.METAR_PROXY_BASE}${encodeURIComponent(directUrl)}`,
        `${API_URLS.METAR_PROXY_ALT_BASE}${bbox}&hours=2&format=json`,
    ];

    let lastError = null;
    for (const candidateUrl of candidateUrls) {
        try {
            const result = await fetchJsonWithTimeout(candidateUrl);
            if (Array.isArray(result)) return result;
        } catch (err) {
            lastError = err;
        }
    }
    if (lastError) throw lastError;
    return [];
}
