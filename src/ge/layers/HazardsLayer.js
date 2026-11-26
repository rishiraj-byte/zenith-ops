import { zfetch } from '../netshim.js';
import { API_URLS, POLL_INTERVALS } from '../constants/dataSources.js';

export const REQUEST_TIMEOUT_MS = 12000;
export const MAX_EVENTS = 1800;

export const CATEGORY_STYLES = {
    wildfires: { color: '#ff6b3d', icon: 'WF', label: 'Wildfire' },
    severeStorms: { color: '#ffb347', icon: 'ST', label: 'Storm' },
    volcanoes: { color: '#ff3333', icon: 'VO', label: 'Volcano' },
    floods: { color: '#3ea7ff', icon: 'FL', label: 'Flood' },
    landslides: { color: '#d38c5f', icon: 'LS', label: 'Landslide' },
    drought: { color: '#d3a55f', icon: 'DR', label: 'Drought' },
    snow: { color: '#bcd8ff', icon: 'SN', label: 'Snow' },
    seaLakeIce: { color: '#7bd5ff', icon: 'IC', label: 'Ice' },
    tempExtremes: { color: '#ff8855', icon: 'TX', label: 'Temp Extreme' },
    dustHaze: { color: '#cfa872', icon: 'DH', label: 'Dust/Haze' },
    waterColor: { color: '#4cb6ff', icon: 'WC', label: 'Water Color' },
};

export function getCategoryInfo(categoryId) {
    return CATEGORY_STYLES[categoryId] || {
        color: '#ffaa00',
        icon: 'HZ',
        label: 'Hazard',
    };
}

export function createHazardIconDataUri(categoryInfo) {
    const canvas = document.createElement('canvas');
    canvas.width = 36;
    canvas.height = 36;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const color = categoryInfo.color || '#ffaa00';
    const icon = categoryInfo.icon || 'HZ';

    ctx.clearRect(0, 0, 36, 36);
    ctx.beginPath();
    ctx.arc(18, 18, 11, 0, Math.PI * 2);
    ctx.fillStyle = `${color}33`;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(icon, 18, 18);

    return canvas.toDataURL('image/png');
}

export function extractGeometryPosition(geometry) {
    if (!geometry) return null;

    if (geometry.type === 'Point' && Array.isArray(geometry.coordinates)) {
        const [lng, lat] = geometry.coordinates;
        if (Number.isFinite(lng) && Number.isFinite(lat)) {
            return { lng, lat };
        }
        return null;
    }

    const coords = geometry.coordinates;
    if (!Array.isArray(coords)) return null;

    let sample = coords;
    while (Array.isArray(sample) && Array.isArray(sample[0])) {
        sample = sample[sample.length - 1];
    }
    if (!Array.isArray(sample) || sample.length < 2) return null;

    const [lng, lat] = sample;
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    return { lng, lat };
}

export function normalizeEonetEvents(payload) {
    const events = Array.isArray(payload?.events) ? payload.events : [];

    return events
        .map((event) => {
            const geometries = Array.isArray(event?.geometry) ? event.geometry : [];
            if (!geometries.length) return null;

            const latestGeometry = geometries.reduce((latest, item) => {
                const itemTime = Date.parse(item?.date || '');
                const latestTime = Date.parse(latest?.date || '');
                if (!latest || (Number.isFinite(itemTime) && itemTime > latestTime)) {
                    return item;
                }
                return latest;
            }, null);

            const point = extractGeometryPosition(latestGeometry);
            if (!point) return null;

            const primaryCategory = Array.isArray(event.categories) ? event.categories[0] : null;
            const categoryId = primaryCategory?.id || 'unknown';
            const categoryTitle = primaryCategory?.title || 'Unknown';
            const categoryInfo = getCategoryInfo(categoryId);

            const sources = Array.isArray(event.sources) ? event.sources : [];
            const sourceLabel = sources.length
                ? sources.map((src) => src?.id).filter(Boolean).join(', ')
                : 'EONET';
            const sourceRef = sources.find((src) => src?.url)?.url || event.link || API_URLS.EONET_OPEN_EVENTS;

            const magnitudeValue = latestGeometry?.magnitudeValue;
            const magnitudeUnit = latestGeometry?.magnitudeUnit;
            const magnitudeText =
                Number.isFinite(Number(magnitudeValue))
                    ? `${Number(magnitudeValue).toFixed(1)} ${magnitudeUnit || ''}`.trim()
                    : 'N/A';

            return {
                id: event.id || `${event.title}-${point.lat}-${point.lng}`,
                name: event.title || 'Natural Hazard',
                lat: point.lat,
                lng: point.lng,
                categoryId,
                category: categoryTitle,
                severity: magnitudeText,
                updatedAt: latestGeometry?.date || null,
                status: event.closed ? 'CLOSED' : 'ACTIVE',
                source: sourceLabel,
                reference: sourceRef,
                description: event.description || 'No additional details.',
                style: categoryInfo,
            };
        })
        .filter(Boolean)
        .slice(0, MAX_EVENTS);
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
