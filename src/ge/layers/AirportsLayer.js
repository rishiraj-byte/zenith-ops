import { zfetch } from '../netshim.js';
const Cesium = { Color: { fromCssColorString: (c) => ({ css: c, withAlpha: (a) => ({ css: c, alpha: a }) }) }, Cartesian3: { fromDegrees: (lon, lat, h) => ({ lon, lat, h }) }, VerticalOrigin: { BOTTOM: 1, CENTER: 0 }, HorizontalOrigin: { CENTER: 0 } };
import { API_URLS, POLL_INTERVALS } from '../constants/dataSources.js';

export const REQUEST_TIMEOUT_MS = 18000;
export const MAX_AIRPORTS = 12000;

export const TYPE_PRIORITY = {
    large_airport: 4,
    medium_airport: 3,
    small_airport: 2,
    heliport: 1,
};

export const TYPE_STYLE = {
    large_airport: {
        color: Cesium.Color.fromCssColorString('#93c5fd').withAlpha(0.95),
        size: 6,
        tag: 'LG',
    },
    medium_airport: {
        color: Cesium.Color.fromCssColorString('#60a5fa').withAlpha(0.92),
        size: 5,
        tag: 'MD',
    },
    default: {
        color: Cesium.Color.fromCssColorString('#38bdf8').withAlpha(0.85),
        size: 4,
        tag: 'AP',
    },
};

export function toNumber(value) {
    const parsed = Number.parseFloat(String(value ?? ''));
    return Number.isFinite(parsed) ? parsed : null;
}

export function escapeCsvCell(value) {
    if (value === undefined || value === null) return '';
    return String(value).trim();
}

export function parseCsvLine(line) {
    const cells = [];
    let current = '';
    let inQuotes = false;

    for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];

        if (ch === '"') {
            if (inQuotes && line[i + 1] === '"') {
                current += '"';
                i += 1;
            } else {
                inQuotes = !inQuotes;
            }
            continue;
        }

        if (ch === ',' && !inQuotes) {
            cells.push(current);
            current = '';
            continue;
        }

        current += ch;
    }

    cells.push(current);
    return cells.map((cell) => escapeCsvCell(cell));
}

export function parseOurAirportsCsv(rawText) {
    const lines = String(rawText || '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);

    if (!lines.length) return [];

    const header = parseCsvLine(lines[0]);
    const indexByField = new Map(header.map((field, idx) => [field.replace(/^"|"$/g, ''), idx]));

    const getIndex = (field) => indexByField.get(field);

    const idIdx = getIndex('ident');
    const typeIdx = getIndex('type');
    const nameIdx = getIndex('name');
    const latIdx = getIndex('latitude_deg');
    const lonIdx = getIndex('longitude_deg');
    const elevIdx = getIndex('elevation_ft');
    const countryIdx = getIndex('iso_country');
    const regionIdx = getIndex('iso_region');
    const cityIdx = getIndex('municipality');
    const scheduledIdx = getIndex('scheduled_service');
    const iataIdx = getIndex('iata_code');
    const gpsIdx = getIndex('gps_code');
    const wikiIdx = getIndex('wikipedia_link');

    if (
        idIdx === undefined ||
        typeIdx === undefined ||
        nameIdx === undefined ||
        latIdx === undefined ||
        lonIdx === undefined
    ) {
        return [];
    }

    const airports = [];

    for (let i = 1; i < lines.length; i += 1) {
        const row = parseCsvLine(lines[i]);
        if (row.length <= lonIdx) continue;

        const ident = row[idIdx];
        const type = row[typeIdx] || 'unknown';
        const name = row[nameIdx] || ident || 'Unknown Airport';
        const lat = toNumber(row[latIdx]);
        const lon = toNumber(row[lonIdx]);

        if (!ident || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;

        const scheduledService = String(row[scheduledIdx] || '').toLowerCase() === 'yes';
        const iata = row[iataIdx] || '';

        const includeAirport =
            type === 'large_airport' ||
            type === 'medium_airport' ||
            (scheduledService && type !== 'closed') ||
            Boolean(iata);

        if (!includeAirport) continue;

        const elevationFt = toNumber(row[elevIdx]);
        const elevationM = Number.isFinite(elevationFt) ? Math.round(elevationFt * 0.3048) : null;
        const priority = TYPE_PRIORITY[type] || 0;

        airports.push({
            id: ident,
            type,
            name,
            lat,
            lon,
            iata,
            gps: row[gpsIdx] || '',
            country: row[countryIdx] || 'N/A',
            region: row[regionIdx] || 'N/A',
            city: row[cityIdx] || 'N/A',
            scheduledService: scheduledService ? 'YES' : 'NO',
            elevation: Number.isFinite(elevationM) ? `${elevationM} m` : 'N/A',
            source: 'OurAirports Open Data',
            reference:
                row[wikiIdx] ||
                `https://ourairports.com/airports/${encodeURIComponent(ident)}/`,
            _priority: priority,
        });
    }

    return airports
        .sort((a, b) => {
            if (a._priority !== b._priority) return b._priority - a._priority;
            if (a.country !== b.country) return a.country.localeCompare(b.country);
            return a.name.localeCompare(b.name);
        })
        .slice(0, MAX_AIRPORTS)
        .map(({ _priority, ...airport }) => airport);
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

export function getStyle(type) {
    if (type === 'large_airport') return TYPE_STYLE.large_airport;
    if (type === 'medium_airport') return TYPE_STYLE.medium_airport;
    return TYPE_STYLE.default;
}
