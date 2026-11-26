import { zfetch } from '../netshim.js';
import { API_URLS, POLL_INTERVALS } from '../constants/dataSources.js';

export const REQUEST_TIMEOUT_MS = 12000;
export const MIN_PROBABILITY = 8;
export const MAX_POINTS = 9000;
export const DECIMATION_LON_STEP = 3;
export const DECIMATION_LAT_STEP = 2;

export function toNormalizedLongitude(lon) {
    if (!Number.isFinite(lon)) return null;
    if (lon > 180) return lon - 360;
    return lon;
}

export function getAuroraStyle(probability) {
    if (probability >= 30) return { color: '#ef4444', size: 7.6, code: 'H' };
    if (probability >= 22) return { color: '#f97316', size: 6.6, code: 'M' };
    if (probability >= 15) return { color: '#eab308', size: 5.7, code: 'E' };
    return { color: '#84cc16', size: 4.8, code: 'L' };
}

export function createAuroraIcon(style) {
    const canvas = document.createElement('canvas');
    canvas.width = 30;
    canvas.height = 30;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, 30, 30);
    ctx.beginPath();
    ctx.arc(15, 15, 8.8, 0, Math.PI * 2);
    ctx.fillStyle = `${style.color}3d`;
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = style.color;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 8px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(style.code, 15, 15);

    return canvas.toDataURL('image/png');
}

export function normalizeAuroraGrid(payload) {
    const rows = Array.isArray(payload?.coordinates) ? payload.coordinates : [];
    const observationTime = payload?.['Observation Time'] || 'N/A';
    const forecastTime = payload?.['Forecast Time'] || 'N/A';
    const source = 'NOAA SWPC Aurora Model (Ovation)';

    const filtered = [];
    for (const row of rows) {
        if (!Array.isArray(row) || row.length < 3) continue;
        const rawLon = Number(row[0]);
        const lat = Number(row[1]);
        const probability = Number(row[2]);
        if (!Number.isFinite(rawLon) || !Number.isFinite(lat) || !Number.isFinite(probability)) continue;
        if (probability < MIN_PROBABILITY) continue;

        const lon = toNormalizedLongitude(rawLon);
        if (!Number.isFinite(lon)) continue;

        const lonBucket = Math.round(rawLon);
        const latBucket = Math.round(lat);
        const isHighSignal = probability >= 25;
        const decimationPass =
            lonBucket % DECIMATION_LON_STEP === 0 &&
            latBucket % DECIMATION_LAT_STEP === 0;
        if (!isHighSignal && !decimationPass) continue;

        const style = getAuroraStyle(probability);
        filtered.push({
            id: `aurora-${lonBucket}-${latBucket}`,
            name: 'Aurora Probability Cell',
            lon,
            lat,
            probability,
            style,
            observationTime,
            forecastTime,
            source,
            reference: API_URLS.SWPC_AURORA_LATEST,
        });
    }

    if (filtered.length <= MAX_POINTS) return filtered;

    const stride = Math.ceil(filtered.length / MAX_POINTS);
    return filtered.filter((_, index) => index % stride === 0);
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
        return await response.json();
    } finally {
        clearTimeout(timeoutId);
    }
}
