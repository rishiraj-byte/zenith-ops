import { API_URLS, POLL_INTERVALS } from '../constants/dataSources.js';
import { getRuntimeKey } from '../utils/runtimeEnv.js';
import { fetchJsonWithPolicy } from '../utils/network.js';
import { normalizeNgaPortRows } from '../services/maritimePorts.js';

export const REQUEST_TIMEOUT_MS = 16000;
export const MAX_PORTS = 4200;
export const MAX_VESSELS = 5000;
export const AIS_SYNC_INTERVAL_MS = 2000;
export const PORT_SOURCE_NAME = 'NGA World Port Index';
export const MARITIME_SOURCE_NAME = 'NGA World Port Index + AISstream';

export function toNumber(value) {
    const parsed = Number.parseFloat(String(value ?? ''));
    return Number.isFinite(parsed) ? parsed : null;
}

export function createPortIcon() {
    const canvas = document.createElement('canvas');
    canvas.width = 30;
    canvas.height = 30;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, 30, 30);
    ctx.beginPath();
    ctx.arc(15, 15, 9, 0, Math.PI * 2);
    ctx.fillStyle = '#38bdf833';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#38bdf8';
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 8px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('PT', 15, 15);

    return canvas.toDataURL('image/png');
}

export function createVesselIcon() {
    const canvas = document.createElement('canvas');
    canvas.width = 30;
    canvas.height = 30;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, 30, 30);
    ctx.beginPath();
    ctx.arc(15, 15, 9, 0, Math.PI * 2);
    ctx.fillStyle = '#00ffcc2e';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#00ffcc';
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 8px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('VS', 15, 15);

    return canvas.toDataURL('image/png');
}

export async function fetchPortsAllPages() {
    const payload = await fetchJsonWithPolicy(API_URLS.MARITIME_PORTS_MANIFEST, {
        timeoutMs: REQUEST_TIMEOUT_MS,
        retries: 1,
        circuitKey: 'maritime:ports:manifest',
    });

    return normalizeNgaPortRows(payload, MAX_PORTS);
}

export function pickField(obj, fields) {
    for (const field of fields) {
        if (obj && obj[field] !== undefined && obj[field] !== null && obj[field] !== '') {
            return obj[field];
        }
    }
    return null;
}

export function normalizeAisPosition(rawPayload) {
    const payload = rawPayload || {};
    const message = payload.Message || payload.message || payload;
    const position =
        message.PositionReport ||
        message.positionReport ||
        message.PositionReportClassA ||
        message.PositionReportClassB ||
        message.StandardClassBPositionReport ||
        payload.PositionReport ||
        payload.PositionReportClassA ||
        payload.PositionReportClassB ||
        null;

    if (!position) return null;

    const meta = payload.MetaData || payload.metadata || payload.metaData || {};
    const mmsi = String(
        pickField(position, ['UserID', 'UserId', 'MMSI', 'mmsi']) ||
        pickField(meta, ['MMSI', 'mmsi']) ||
        ''
    ).trim();
    if (!mmsi) return null;

    const lat = toNumber(pickField(position, ['Latitude', 'latitude', 'Lat', 'lat']));
    const lon = toNumber(pickField(position, ['Longitude', 'longitude', 'Lon', 'lon']));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

    const sog = toNumber(pickField(position, ['Sog', 'SOG', 'speedOverGround']));
    const cog = toNumber(pickField(position, ['Cog', 'COG', 'courseOverGround']));
    const heading = toNumber(pickField(position, ['TrueHeading', 'Heading', 'heading']));
    const navStatus = pickField(position, ['NavigationalStatus', 'NavStatus']) || 'N/A';

    return {
        mmsi,
        lat,
        lon,
        sog,
        cog,
        heading,
        navStatus,
        updated: new Date().toISOString(),
    };
}

export function normalizeAisStatic(rawPayload) {
    const payload = rawPayload || {};
    const message = payload.Message || payload.message || payload;
    const ship =
        message.ShipStaticData ||
        message.shipStaticData ||
        payload.ShipStaticData ||
        null;

    if (!ship) return null;

    const meta = payload.MetaData || payload.metadata || payload.metaData || {};
    const mmsi = String(
        pickField(ship, ['UserID', 'UserId', 'MMSI', 'mmsi']) ||
        pickField(meta, ['MMSI', 'mmsi']) ||
        ''
    ).trim();
    if (!mmsi) return null;

    return {
        mmsi,
        name: pickField(ship, ['Name', 'ShipName', 'name']) || pickField(meta, ['ShipName', 'shipName']) || `MMSI ${mmsi}`,
        callSign: pickField(ship, ['CallSign', 'callSign']) || pickField(meta, ['CallSign', 'callSign']) || 'N/A',
        destination: pickField(ship, ['Destination', 'destination']) || pickField(meta, ['Destination']) || 'N/A',
        imo: pickField(ship, ['ImoNumber', 'IMO', 'imo']) || pickField(meta, ['ImoNumber']) || 'N/A',
        shipType: pickField(ship, ['Type', 'ShipType']) || pickField(meta, ['ShipType']) || 'N/A',
    };
}

export function toAisMessageList(eventPayload) {
    if (Array.isArray(eventPayload)) return eventPayload;
    if (Array.isArray(eventPayload?.Messages)) return eventPayload.Messages;
    return [eventPayload];
}
