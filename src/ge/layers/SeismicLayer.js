import { zfetch } from '../netshim.js';
import { API_URLS, POLL_INTERVALS } from '../constants/dataSources.js';

export const REQUEST_TIMEOUT_MS = 12000;
export const IRIS_LOOKBACK_DAYS = 7;
export const IRIS_MIN_MAGNITUDE = 2.5;
export const MAX_SEISMIC_EVENTS = 2500;

export function formatDateOnly(date) {
    return date.toISOString().slice(0, 10);
}

export function buildIrisQueryUrl() {
    const end = new Date();
    const start = new Date(end.getTime() - IRIS_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
    const params = new URLSearchParams({
        format: 'text',
        starttime: formatDateOnly(start),
        endtime: formatDateOnly(end),
        minmagnitude: String(IRIS_MIN_MAGNITUDE),
        limit: String(MAX_SEISMIC_EVENTS),
    });
    return `${API_URLS.IRIS_EARTHQUAKES_TEXT}&${params.toString()}`;
}

export async function fetchJsonWithTimeout(url, timeoutMs = REQUEST_TIMEOUT_MS) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await zfetch(url, { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json();
    } finally {
        clearTimeout(timeoutId);
    }
}

export async function fetchTextWithTimeout(url, timeoutMs = REQUEST_TIMEOUT_MS) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await zfetch(url, { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.text();
    } finally {
        clearTimeout(timeoutId);
    }
}

export function normalizeGeoJsonFeatures(payload, sourceLabel) {
    const features = Array.isArray(payload?.features) ? payload.features : [];
    return features
        .map((feature) => {
            const coordinates = feature?.geometry?.coordinates;
            if (!Array.isArray(coordinates) || coordinates.length < 2) return null;

            const [lng, lat, depth = 0] = coordinates;
            const properties = feature?.properties || {};
            const mag = Number(properties.mag);
            const eventTime = Number(properties.time);

            if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

            return {
                id: feature.id || `${eventTime}-${lat}-${lng}`,
                geometry: {
                    type: 'Point',
                    coordinates: [lng, lat, Number.isFinite(depth) ? depth : 0],
                },
                properties: {
                    ...properties,
                    mag: Number.isFinite(mag) ? mag : 0,
                    time: Number.isFinite(eventTime) ? eventTime : Date.now(),
                    source: sourceLabel,
                },
            };
        })
        .filter(Boolean);
}

export function parseIrisTextFeed(text) {
    if (!text || typeof text !== 'string') return [];
    const lines = text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'));

    return lines
        .map((line) => {
            const parts = line.split('|');
            if (parts.length < 12) return null;

            const [
                eventId,
                eventTime,
                latRaw,
                lngRaw,
                depthRaw,
                ,
                ,
                ,
                ,
                magType,
                magRaw,
                ,
                place,
            ] = parts;

            const lat = Number(latRaw);
            const lng = Number(lngRaw);
            const depth = Number(depthRaw);
            const mag = Number(magRaw);
            const timeMs = Date.parse(eventTime);

            if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

            return {
                id: eventId || `${timeMs}-${lat}-${lng}`,
                geometry: {
                    type: 'Point',
                    coordinates: [lng, lat, Number.isFinite(depth) ? depth : 0],
                },
                properties: {
                    mag: Number.isFinite(mag) ? mag : 0,
                    magType: magType || 'N/A',
                    place: place || 'Unknown',
                    title: `${magType || 'EQ'} ${Number.isFinite(mag) ? mag.toFixed(1) : 'N/A'} - ${place || 'Unknown'}`,
                    time: Number.isFinite(timeMs) ? timeMs : Date.now(),
                    tsunami: 0,
                    source: 'IRIS',
                },
            };
        })
        .filter(Boolean);
}

export function dedupeFeatures(features) {
    const seen = new Set();
    const result = [];

    for (const feature of features) {
        const coords = feature?.geometry?.coordinates || [];
        const props = feature?.properties || {};
        const eventTime = Number(props.time) || 0;
        const lat = Number(coords[1]);
        const lng = Number(coords[0]);
        const key = feature.id || `${eventTime}-${lat.toFixed(3)}-${lng.toFixed(3)}`;

        if (seen.has(key)) continue;
        seen.add(key);
        result.push(feature);

        if (result.length >= MAX_SEISMIC_EVENTS) break;
    }

    return result;
}
