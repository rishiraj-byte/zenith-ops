import { zfetch } from '../netshim.js';
import { API_URLS, POLL_INTERVALS } from '../constants/dataSources.js';

export const REQUEST_TIMEOUT_MS = 12000;
export const MAX_EVENTS = 500;
export const GEO_ALTITUDE_METERS = 35786000;

export const SATELLITE_SUBPOINTS = {
    16: { lon: -75.2, lat: 0 },
    17: { lon: -137.2, lat: 0 },
    18: { lon: -137.2, lat: 0 },
    19: { lon: -75.2, lat: 0 },
};

export const CLASS_STYLE = {
    X: { color: '#ef4444', code: 'X' },
    M: { color: '#f97316', code: 'M' },
    C: { color: '#f59e0b', code: 'C' },
    B: { color: '#84cc16', code: 'B' },
    A: { color: '#60a5fa', code: 'A' },
    U: { color: '#9ca3af', code: 'U' },
};

export function parseFlareClass(value) {
    const raw = String(value || '').trim().toUpperCase();
    const letter = raw.charAt(0);
    if (!CLASS_STYLE[letter]) {
        return { letter: 'U', level: null, full: raw || 'UNKNOWN', style: CLASS_STYLE.U };
    }
    const level = Number.parseFloat(raw.slice(1));
    return {
        letter,
        level: Number.isFinite(level) ? level : null,
        full: raw,
        style: CLASS_STYLE[letter],
    };
}

export function classScore(parsedClass) {
    const baseMap = { X: 500, M: 300, C: 150, B: 60, A: 20, U: 0 };
    const base = baseMap[parsedClass.letter] || 0;
    return base + (Number.isFinite(parsedClass.level) ? parsedClass.level : 0);
}

export function createFlareIcon(style) {
    const canvas = document.createElement('canvas');
    canvas.width = 30;
    canvas.height = 30;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, 30, 30);
    ctx.beginPath();
    ctx.arc(15, 15, 8.8, 0, Math.PI * 2);
    ctx.fillStyle = `${style.color}33`;
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = style.color;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(style.code, 15, 15);

    return canvas.toDataURL('image/png');
}

export function toIsoOrNA(value) {
    const ts = Date.parse(String(value || ''));
    if (!Number.isFinite(ts)) return 'N/A';
    return new Date(ts).toISOString();
}

export function hashJitter(seed) {
    let hash = 0;
    const s = String(seed || '');
    for (let i = 0; i < s.length; i += 1) {
        hash = (hash * 31 + s.charCodeAt(i)) & 0xffffffff;
    }
    return ((hash % 1000) / 1000 - 0.5) * 12;
}

export function normalizeSolarFlares(payload) {
    const rows = Array.isArray(payload) ? payload : [];
    const now = Date.now();
    const maxAgeMs = 7 * 24 * 60 * 60 * 1000;

    const normalized = rows
        .map((row, index) => {
            const beginRaw = row?.begin_time;
            const maxRaw = row?.max_time;
            const endRaw = row?.end_time;
            const flareClass = parseFlareClass(row?.max_class || row?.begin_class || row?.end_class);
            const satellite = Number.parseInt(String(row?.satellite || ''), 10);
            const subpoint = SATELLITE_SUBPOINTS[satellite] || { lon: -75.2, lat: 0 };

            const maxTs = Date.parse(String(maxRaw || beginRaw || ''));
            if (!Number.isFinite(maxTs)) return null;
            if (now - maxTs > maxAgeMs) return null;

            const jitter = hashJitter(`${satellite}-${maxRaw}-${index}`);
            const lat = subpoint.lat + jitter * 0.55;
            const lon = subpoint.lon + jitter * 0.35;

            const id = `flare-${satellite}-${String(maxRaw || beginRaw || index)}-${index}`.replace(
                /[^a-zA-Z0-9_.-]/g,
                '_'
            );

            return {
                id,
                name: `GOES-${Number.isFinite(satellite) ? satellite : 'UNK'} X-ray Flare`,
                satellite: Number.isFinite(satellite) ? String(satellite) : 'N/A',
                flareClass: flareClass.full,
                classLetter: flareClass.letter,
                beginTime: toIsoOrNA(beginRaw),
                maxTime: toIsoOrNA(maxRaw),
                endTime: toIsoOrNA(endRaw),
                maxXrayLong: Number.isFinite(Number(row?.max_xrlong))
                    ? String(Number(row.max_xrlong))
                    : 'N/A',
                maxRatio: Number.isFinite(Number(row?.max_ratio))
                    ? String(Number(row.max_ratio))
                    : 'N/A',
                currentXrayLong: Number.isFinite(Number(row?.current_int_xrlong))
                    ? String(Number(row.current_int_xrlong))
                    : 'N/A',
                lat,
                lon,
                style: flareClass.style,
                source: 'NOAA SWPC GOES X-ray Flares',
                reference: API_URLS.SWPC_XRAY_FLARES_7D,
                _score: classScore(flareClass),
                _maxTs: maxTs,
            };
        })
        .filter(Boolean)
        .sort((a, b) => b._score - a._score || b._maxTs - a._maxTs)
        .slice(0, MAX_EVENTS);

    return normalized;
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
