import { zfetch } from '../netshim.js';
import { API_URLS, POLL_INTERVALS } from '../constants/dataSources.js';

export const REQUEST_TIMEOUT_MS = 15000;
export const MAX_EVENTS = 650;
export const RECENT_WINDOW_DAYS = 120;

export const ALERT_COLORS = {
    red: '#ef4444',
    orange: '#f97316',
    green: '#22c55e',
    unknown: '#9ca3af',
};

export const EVENT_TYPE_LABELS = {
    EQ: 'Earthquake',
    TC: 'Tropical Cyclone',
    FL: 'Flood',
    DR: 'Drought',
    WF: 'Wildfire',
    VO: 'Volcano',
    TS: 'Tsunami',
};

export function toTimestamp(value) {
    if (!value) return null;
    const ts = Date.parse(String(value));
    return Number.isFinite(ts) ? ts : null;
}

export function toIsoOrNA(value) {
    const ts = toTimestamp(value);
    if (!ts) return 'N/A';
    return new Date(ts).toISOString();
}

export function getAlertColor(alertLevel) {
    const key = String(alertLevel || 'unknown').trim().toLowerCase();
    return ALERT_COLORS[key] || ALERT_COLORS.unknown;
}

export function getEventTypeLabel(code) {
    const normalized = String(code || 'UN').trim().toUpperCase();
    return EVENT_TYPE_LABELS[normalized] || `Type ${normalized}`;
}

export function createDisasterIconDataUri(eventType, alertLevel) {
    const color = getAlertColor(alertLevel);
    const code = String(eventType || 'UN').trim().toUpperCase().slice(0, 2) || 'UN';

    const canvas = document.createElement('canvas');
    canvas.width = 36;
    canvas.height = 36;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, 36, 36);
    ctx.beginPath();
    ctx.arc(18, 18, 12, 0, Math.PI * 2);
    ctx.fillStyle = `${color}33`;
    ctx.fill();
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = color;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(code, 18, 18);

    return canvas.toDataURL('image/png');
}

export function normalizeDisasterEvents(payload) {
    const features = Array.isArray(payload?.features) ? payload.features : [];
    const nowMs = Date.now();
    const recentWindowMs = RECENT_WINDOW_DAYS * 24 * 60 * 60 * 1000;

    return features
        .map((feature) => {
            const coords = feature?.geometry?.coordinates;
            if (!Array.isArray(coords) || coords.length < 2) return null;

            const [lng, lat] = coords;
            if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;

            const props = feature?.properties || {};
            const eventId = props.eventid ?? 'unknown';
            const episodeId = props.episodeid ?? 'unknown';
            const entityId = `gdacs-${eventId}-${episodeId}`;

            const eventType = String(props.eventtype || 'UN').toUpperCase();
            const eventTypeLabel = getEventTypeLabel(eventType);
            const alertLevel = String(props.alertlevel || 'Unknown');
            const alertScore = Number(props.alertscore);
            const isCurrent = String(props.iscurrent || 'false').toLowerCase() === 'true';

            const fromTs = toTimestamp(props.fromdate);
            const toTs = toTimestamp(props.todate);
            const modifiedTs = toTimestamp(props.datemodified);
            const updatedTs = modifiedTs || toTs || fromTs;
            const isRecent = Boolean(updatedTs && nowMs - updatedTs <= recentWindowMs);

            if (!isCurrent && !isRecent && !(Number.isFinite(alertScore) && alertScore >= 2)) {
                return null;
            }

            const severityText =
                props?.severitydata?.severitytext ||
                props.htmldescription ||
                props.description ||
                'N/A';

            const reportUrl =
                props?.url?.report ||
                props?.url?.details ||
                props?.url?.geometry ||
                API_URLS.GDACS_EVENTS;

            const source = props.source || 'GDACS';
            const name = props.name || props.description || `${eventTypeLabel} Alert`;
            const country = props.country || 'Unknown';

            return {
                id: entityId,
                eventId: String(eventId),
                episodeId: String(episodeId),
                name,
                eventType,
                eventTypeLabel,
                alertLevel,
                alertScore: Number.isFinite(alertScore) ? alertScore : null,
                isCurrent,
                country,
                source,
                glide: props.glide || 'N/A',
                severity: severityText,
                description: props.description || 'No description available.',
                from: toIsoOrNA(props.fromdate),
                to: toIsoOrNA(props.todate),
                updated: toIsoOrNA(props.datemodified || props.todate || props.fromdate),
                reference: reportUrl,
                lat,
                lng,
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
