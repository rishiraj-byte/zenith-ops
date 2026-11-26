import { zfetch } from '../netshim.js';
import { API_URLS, POLL_INTERVALS } from '../constants/dataSources.js';

export const REQUEST_TIMEOUT_MS = 12000;
export const MAX_ALERTS = 1500;

export const SEVERITY_STYLE = {
    extreme: { color: '#ef4444', short: 'EX' },
    severe: { color: '#f97316', short: 'SV' },
    moderate: { color: '#f59e0b', short: 'MD' },
    minor: { color: '#eab308', short: 'MN' },
    unknown: { color: '#9ca3af', short: 'UN' },
};

export function normalizeSeverity(value) {
    const key = String(value || 'unknown').trim().toLowerCase();
    return SEVERITY_STYLE[key] || SEVERITY_STYLE.unknown;
}

export function toIsoOrNA(value) {
    if (!value) return 'N/A';
    const ts = Date.parse(String(value));
    if (!Number.isFinite(ts)) return 'N/A';
    return new Date(ts).toISOString();
}

export function sanitizeAlertId(id) {
    return String(id || '')
        .replace(/^urn:oid:/i, '')
        .replace(/[^a-zA-Z0-9_.-]/g, '_');
}

export function getRingCentroid(ring) {
    if (!Array.isArray(ring) || ring.length < 3) return null;
    const points = ring.filter(
        (point) =>
            Array.isArray(point) &&
            point.length >= 2 &&
            Number.isFinite(point[0]) &&
            Number.isFinite(point[1])
    );
    if (points.length < 3) return null;

    // Planar centroid approximation is sufficient at alert polygon scales.
    let areaAcc = 0;
    let cxAcc = 0;
    let cyAcc = 0;

    for (let i = 0; i < points.length - 1; i += 1) {
        const [x0, y0] = points[i];
        const [x1, y1] = points[i + 1];
        const cross = x0 * y1 - x1 * y0;
        areaAcc += cross;
        cxAcc += (x0 + x1) * cross;
        cyAcc += (y0 + y1) * cross;
    }

    const area = areaAcc / 2;
    if (Math.abs(area) < 1e-7) {
        const avg = points.reduce(
            (acc, [lng, lat]) => ({ lng: acc.lng + lng, lat: acc.lat + lat }),
            { lng: 0, lat: 0 }
        );
        return {
            lng: avg.lng / points.length,
            lat: avg.lat / points.length,
        };
    }

    return {
        lng: cxAcc / (6 * area),
        lat: cyAcc / (6 * area),
    };
}

export function computeGeometryCenter(geometry) {
    if (!geometry || !geometry.type) return null;
    const { type, coordinates } = geometry;

    if (type === 'Point' && Array.isArray(coordinates) && coordinates.length >= 2) {
        const [lng, lat] = coordinates;
        if (Number.isFinite(lng) && Number.isFinite(lat)) return { lng, lat };
        return null;
    }

    if (type === 'Polygon' && Array.isArray(coordinates)) {
        for (const ring of coordinates) {
            const centroid = getRingCentroid(ring);
            if (centroid) return centroid;
        }
        return null;
    }

    if (type === 'MultiPolygon' && Array.isArray(coordinates)) {
        for (const polygon of coordinates) {
            if (!Array.isArray(polygon)) continue;
            for (const ring of polygon) {
                const centroid = getRingCentroid(ring);
                if (centroid) return centroid;
            }
        }
    }

    return null;
}

export function createWeatherAlertIcon(style) {
    const canvas = document.createElement('canvas');
    canvas.width = 34;
    canvas.height = 34;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, 34, 34);
    ctx.beginPath();
    ctx.arc(17, 17, 11.2, 0, Math.PI * 2);
    ctx.fillStyle = `${style.color}33`;
    ctx.fill();
    ctx.lineWidth = 2.1;
    ctx.strokeStyle = style.color;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(style.short, 17, 17);

    return canvas.toDataURL('image/png');
}

export function normalizeAlerts(payload) {
    const features = Array.isArray(payload?.features) ? payload.features : [];
    const dedup = new Map();
    const nowMs = Date.now();

    for (const feature of features) {
        const properties = feature?.properties || {};
        const center = computeGeometryCenter(feature?.geometry);
        if (!center) continue;

        const rawId = feature?.id || properties.id || `${properties.event}-${properties.areaDesc}`;
        const id = sanitizeAlertId(rawId);
        if (!id) continue;

        const expiresTs = Date.parse(String(properties.expires || ''));
        if (Number.isFinite(expiresTs) && expiresTs < nowMs) continue;

        const style = normalizeSeverity(properties.severity);
        const severity = properties.severity || 'Unknown';
        const urgency = properties.urgency || 'Unknown';
        const certainty = properties.certainty || 'Unknown';
        const event = properties.event || 'Weather Alert';

        dedup.set(id, {
            id,
            name: event,
            lat: center.lat,
            lng: center.lng,
            event,
            severity,
            urgency,
            certainty,
            response: properties.response || 'N/A',
            areaDesc: properties.areaDesc || 'N/A',
            sender: properties.senderName || 'NWS',
            status: properties.status || 'actual',
            messageType: properties.messageType || 'N/A',
            category: properties.category || 'N/A',
            effective: toIsoOrNA(properties.effective),
            onset: toIsoOrNA(properties.onset),
            expires: toIsoOrNA(properties.expires),
            sent: toIsoOrNA(properties.sent),
            updated: toIsoOrNA(properties.updated || properties.sent),
            headline: properties.headline || 'N/A',
            description: properties.description || 'N/A',
            instruction: properties.instruction || 'N/A',
            source: 'NOAA / NWS Alerts',
            reference:
                properties['@id'] ||
                properties.web ||
                feature?.id ||
                API_URLS.NWS_ALERTS_ACTIVE,
            style,
        });
    }

    return Array.from(dedup.values()).slice(0, MAX_ALERTS);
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
