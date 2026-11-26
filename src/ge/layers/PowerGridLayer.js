import { zfetch } from '../netshim.js';
import { API_URLS, POLL_INTERVALS } from '../constants/dataSources.js';

export const REQUEST_TIMEOUT_MS = 18000;
export const MAX_POWER_PLANTS = 5500;
export const MIN_PLANT_CAPACITY_MW = 60;

export function toNumber(value) {
    const parsed = Number.parseFloat(String(value ?? ''));
    return Number.isFinite(parsed) ? parsed : null;
}

export function toIso(value) {
    const ts = Date.parse(String(value || ''));
    return Number.isFinite(ts) ? new Date(ts).toISOString() : 'N/A';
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
            cells.push(current.trim());
            current = '';
            continue;
        }
        current += ch;
    }

    cells.push(current.trim());
    return cells;
}

export function fuelColor(fuel) {
    const key = String(fuel || '').toLowerCase();
    if (key.includes('coal')) return '#6b7280';
    if (key.includes('gas')) return '#60a5fa';
    if (key.includes('hydro')) return '#38bdf8';
    if (key.includes('solar')) return '#f59e0b';
    if (key.includes('wind')) return '#86efac';
    if (key.includes('nuclear')) return '#f472b6';
    return '#facc15';
}

export function createPlantIcon(color) {
    const canvas = document.createElement('canvas');
    canvas.width = 30;
    canvas.height = 30;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, 30, 30);
    ctx.beginPath();
    ctx.arc(15, 15, 9, 0, Math.PI * 2);
    ctx.fillStyle = `${color}33`;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 8px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('PP', 15, 15);

    return canvas.toDataURL('image/png');
}

export function createOutageIcon(level) {
    const color = level === 'SEVERE' ? '#ef4444' : level === 'MODERATE' ? '#f97316' : '#facc15';

    const canvas = document.createElement('canvas');
    canvas.width = 30;
    canvas.height = 30;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, 30, 30);
    ctx.beginPath();
    ctx.arc(15, 15, 9, 0, Math.PI * 2);
    ctx.fillStyle = `${color}38`;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 8px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('OG', 15, 15);

    return canvas.toDataURL('image/png');
}

export function normalizeOutages(payload) {
    const rows = Array.isArray(payload?.results) ? payload.results : [];

    return rows
        .map((row, index) => {
            const lat = toNumber(row?.geo_point_2d?.lat ?? row?.centroid?.lat);
            const lon = toNumber(row?.geo_point_2d?.lon ?? row?.centroid?.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

            const meters = toNumber(row?.metersaffected);
            const level = Number.isFinite(meters) && meters >= 50000
                ? 'SEVERE'
                : Number.isFinite(meters) && meters >= 5000
                    ? 'MODERATE'
                    : 'LOW';

            const utility = row?.utilitydisclaimer || row?.name || 'Unknown Utility';
            const county = row?.county || 'N/A';
            const state = row?.state || 'N/A';
            const id = `outage-${row?.utility_id || utility}-${county}-${state}-${index}`.replace(/[^a-zA-Z0-9_.-]/g, '_');

            return {
                id,
                assetType: 'OUTAGE',
                name: `Outage - ${county}, ${state}`,
                utility,
                county,
                state,
                metersAffected: Number.isFinite(meters) ? Math.round(meters) : null,
                severityLevel: level,
                cause: row?.cause || row?.incident_cause || 'N/A',
                status: row?.statuskind || 'N/A',
                started: toIso(row?.reportedstarttime),
                estRestore: toIso(row?.estimatedrestorationtime),
                lat,
                lon,
                source: 'US DOE ODIN real-time outages',
                reference: API_URLS.ODIN_OUTAGES,
            };
        })
        .filter(Boolean);
}

export function normalizePowerPlants(rawCsv) {
    const lines = String(rawCsv || '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);

    if (lines.length < 2) return [];

    const header = parseCsvLine(lines[0]);
    const indexByField = new Map(header.map((field, idx) => [field, idx]));

    const idxName = indexByField.get('name');
    const idxCountry = indexByField.get('country_long');
    const idxLat = indexByField.get('latitude');
    const idxLon = indexByField.get('longitude');
    const idxFuel = indexByField.get('primary_fuel');
    const idxCapacity = indexByField.get('capacity_mw');
    const idxOwner = indexByField.get('owner');
    const idxSource = indexByField.get('source');
    const idxUrl = indexByField.get('url');
    const idxYear = indexByField.get('commissioning_year');
    const idxId = indexByField.get('gppd_idnr');

    const records = [];

    for (let i = 1; i < lines.length; i += 1) {
        const row = parseCsvLine(lines[i]);
        const lat = toNumber(row[idxLat]);
        const lon = toNumber(row[idxLon]);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

        const capacity = toNumber(row[idxCapacity]);
        if (!Number.isFinite(capacity) || capacity < MIN_PLANT_CAPACITY_MW) continue;

        const idSeed = row[idxId] || `${row[idxName]}-${lat}-${lon}`;
        records.push({
            id: `plant-${idSeed}`.replace(/[^a-zA-Z0-9_.-]/g, '_'),
            assetType: 'POWER_PLANT',
            name: row[idxName] || 'Power Plant',
            country: row[idxCountry] || 'N/A',
            fuel: row[idxFuel] || 'Unknown',
            capacityMw: Math.round(capacity),
            owner: row[idxOwner] || 'N/A',
            commissioned: row[idxYear] || 'N/A',
            lat,
            lon,
            source: row[idxSource] || 'WRI Global Power Plant Database',
            reference: row[idxUrl] || API_URLS.WRI_GLOBAL_POWER_PLANTS_CSV,
        });
    }

    return records
        .sort((a, b) => b.capacityMw - a.capacityMw)
        .slice(0, MAX_POWER_PLANTS);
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
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && typeof parsed.contents === 'string') {
            return JSON.parse(parsed.contents);
        }
        return parsed;
    } finally {
        clearTimeout(timeoutId);
    }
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

export async function fetchOutages() {
    const direct = `${API_URLS.ODIN_OUTAGES}?limit=1200`;
    const proxy = `${API_URLS.ODIN_OUTAGES_PROXY}${encodeURIComponent(direct)}`;

    try {
        return await fetchJsonWithTimeout(direct);
    } catch (err) {
        return fetchJsonWithTimeout(proxy);
    }
}

export async function fetchPowerPlantsCsv() {
    try {
        return await fetchTextWithTimeout(API_URLS.WRI_GLOBAL_POWER_PLANTS_CSV);
    } catch (err) {
        const proxied = `${API_URLS.WRI_GLOBAL_POWER_PLANTS_PROXY}${encodeURIComponent(API_URLS.WRI_GLOBAL_POWER_PLANTS_CSV)}`;
        return fetchTextWithTimeout(proxied, REQUEST_TIMEOUT_MS * 2);
    }
}
