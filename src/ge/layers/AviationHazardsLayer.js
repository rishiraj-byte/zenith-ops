import { zfetch } from '../netshim.js';
import { API_URLS, POLL_INTERVALS } from '../constants/dataSources.js';

export const REQUEST_TIMEOUT_MS = 12000;
export const MAX_HAZARDS = 650;
export const MAX_METAR_HAZARDS = 500;

export const HAZARD_STYLE = {
    CONVECTIVE: { color: '#ef4444', marker: '#ff6b6b' },
    TURB: { color: '#f97316', marker: '#ff9f43' },
    ICE: { color: '#38bdf8', marker: '#7dd3fc' },
    IFR: { color: '#a855f7', marker: '#c084fc' },
    MTW: { color: '#f59e0b', marker: '#fbbf24' },
    UNKNOWN: { color: '#9ca3af', marker: '#cbd5e1' },
};

export const METAR_HAZARD_STYLE = {
    LIFR: { color: '#ef4444', marker: '#f87171' },
    IFR: { color: '#f97316', marker: '#fb923c' },
    MVFR: { color: '#f59e0b', marker: '#fbbf24' },
};

export function toIsoFromEpochSeconds(value) {
    const sec = Number(value);
    if (!Number.isFinite(sec)) return 'N/A';
    return new Date(sec * 1000).toISOString();
}

export function resolveStyle(hazard) {
    const key = String(hazard || '').trim().toUpperCase();
    return HAZARD_STYLE[key] || HAZARD_STYLE.UNKNOWN;
}

export function extractPositions(coords) {
    if (!Array.isArray(coords)) return [];
    return coords
        .map((node) => {
            const lat = Number(node?.lat);
            const lon = Number(node?.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
            return { lat, lon };
        })
        .filter(Boolean);
}

export function computeCentroid(positions) {
    if (!positions.length) return null;
    const sum = positions.reduce(
        (acc, p) => ({ lat: acc.lat + p.lat, lon: acc.lon + p.lon }),
        { lat: 0, lon: 0 }
    );
    return {
        lat: sum.lat / positions.length,
        lon: sum.lon / positions.length,
    };
}

export function normalizeHazards(payload) {
    const rows = Array.isArray(payload) ? payload : [];
    return rows
        .map((row, index) => {
            const positions = extractPositions(row?.coords);
            if (positions.length < 3) return null;

            const centroid = computeCentroid(positions);
            if (!centroid) return null;

            const hazard = String(row?.hazard || 'UNKNOWN').trim().toUpperCase();
            const style = resolveStyle(hazard);
            const icaoId = String(row?.icaoId || '').trim().toUpperCase() || 'UNKNOWN';
            const seriesId = String(row?.seriesId || '').trim().toUpperCase() || `SERIES-${index}`;
            const validFrom = toIsoFromEpochSeconds(row?.validTimeFrom);
            const validTo = toIsoFromEpochSeconds(row?.validTimeTo);
            const hazardType = String(row?.airSigmetType || 'UNKNOWN').trim().toUpperCase();
            const severity = Number.isFinite(Number(row?.severity))
                ? String(Number(row?.severity))
                : 'N/A';
            const altLo1 = Number.isFinite(Number(row?.altitudeLow1))
                ? String(Number(row.altitudeLow1))
                : 'N/A';
            const altLo2 = Number.isFinite(Number(row?.altitudeLow2))
                ? String(Number(row.altitudeLow2))
                : 'N/A';
            const altHi1 = Number.isFinite(Number(row?.altitudeHi1))
                ? String(Number(row.altitudeHi1))
                : 'N/A';
            const altHi2 = Number.isFinite(Number(row?.altitudeHi2))
                ? String(Number(row.altitudeHi2))
                : 'N/A';
            const movementDir = Number.isFinite(Number(row?.movementDir))
                ? `${Math.round(Number(row.movementDir))}°`
                : 'N/A';
            const movementSpd = Number.isFinite(Number(row?.movementSpd))
                ? `${Math.round(Number(row.movementSpd))} kt`
                : 'N/A';

            const id = `airsigmet-${icaoId}-${seriesId}-${String(row?.validTimeFrom || index)}`.replace(
                /[^a-zA-Z0-9_.-]/g,
                '_'
            );

            const positionsFlat = [];
            positions.forEach((p) => {
                positionsFlat.push(p.lon, p.lat);
            });

            return {
                id,
                name: `${hazardType} ${seriesId} ${hazard}`,
                icaoId,
                seriesId,
                hazard,
                hazardType,
                validFrom,
                validTo,
                severity,
                altitudeLow1: altLo1,
                altitudeLow2: altLo2,
                altitudeHigh1: altHi1,
                altitudeHigh2: altHi2,
                movementDir,
                movementSpd,
                rawText: String(row?.rawAirSigmet || 'N/A'),
                receiptTime: String(row?.receiptTime || 'N/A'),
                creationTime: String(row?.creationTime || 'N/A'),
                centroid,
                positionsFlat,
                style,
                source: 'NOAA AviationWeather AIRSIGMET',
                reference: API_URLS.AIRSIGMET,
            };
        })
        .filter(Boolean)
        .slice(0, MAX_HAZARDS);
}

export function normalizeMetarHazards(payload) {
    const rows = Array.isArray(payload) ? payload : [];
    const mapped = [];

    rows.forEach((row, index) => {
        const category = String(row?.fltCat || row?.flight_category || '')
            .trim()
            .toUpperCase();
        if (!METAR_HAZARD_STYLE[category]) return;

        const lat = Number(row?.lat);
        const lon = Number(row?.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

        const icaoId = String(row?.icaoId || '').trim().toUpperCase();
        if (!icaoId) return;

        const obsEpoch = Number(row?.obsTime);
        const style = METAR_HAZARD_STYLE[category];

        mapped.push({
            id: `metar-hz-${icaoId}-${Number.isFinite(obsEpoch) ? obsEpoch : index}`,
            name: `${category} Conditions ${icaoId}`,
            icaoId,
            seriesId: `METAR-${icaoId}`,
            hazard: category,
            hazardType: 'METAR',
            validFrom: toIsoFromEpochSeconds(obsEpoch),
            validTo: 'N/A',
            severity: category,
            altitudeLow1: 'N/A',
            altitudeLow2: 'N/A',
            altitudeHigh1: 'N/A',
            altitudeHigh2: 'N/A',
            movementDir: 'N/A',
            movementSpd: 'N/A',
            rawText: String(row?.rawOb || 'N/A'),
            receiptTime: 'N/A',
            creationTime: 'N/A',
            centroid: { lat, lon },
            positionsFlat: [],
            style,
            source: 'NOAA AviationWeather METAR (IFR/MVFR/LIFR)',
            reference: `https://aviationweather.gov/data/metar?ids=${encodeURIComponent(icaoId)}`,
        });
    });

    return mapped.slice(0, MAX_METAR_HAZARDS);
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

export async function fetchFromCandidates(urls) {
    let lastError = null;
    for (const url of urls) {
        try {
            return await fetchJsonWithTimeout(url);
        } catch (err) {
            lastError = err;
        }
    }
    throw lastError || new Error('All feed candidates failed');
}
