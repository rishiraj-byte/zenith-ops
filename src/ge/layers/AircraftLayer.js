import { API_URLS, POLL_INTERVALS } from '../constants/dataSources.js';
import { fetchJsonWithPolicy } from '../utils/network.js';

export const FEET_TO_METERS = 0.3048;
export const KNOTS_TO_MPS = 0.514444;
export const REQUEST_TIMEOUT_MS = 10000;
export const EARTH_RADIUS_M = 6371000;
export const ANIMATION_INTERVAL_MS = 350;
export const MAX_EXTRAPOLATION_SECONDS = 45;
export const ROTATING_REGION_BATCH_SIZE = 5;
export const MAX_RENDERED_AIRCRAFT = 12000;

export const MILITARY_CALLSIGN_PREFIXES = [
    'RCH', 'CMB', 'KING', 'DUKE', 'NAVY', 'SPAR', 'NATO', 'QID', 'MMF', 'BAF', 'CNV',
];
export const CARGO_CALLSIGN_PREFIXES = [
    'FDX', 'UPS', 'DHL', 'CKS', 'GTI', 'ABX', 'CLX', 'BOX', 'NCR', 'BCS', 'FX',
];
export const MILITARY_TYPE_PREFIXES = [
    'C17', 'C130', 'KC', 'E3', 'P8', 'A400', 'C5', 'F15', 'F16', 'F18', 'B52', 'B1',
];
export const CARGO_TYPE_HINTS = ['744F', '748F', '77F', '76F', '73F', 'A332F', 'A30F'];

export function toRadians(value) {
    return value * Math.PI / 180;
}

export function toDegrees(value) {
    return value * 180 / Math.PI;
}

export function normalizeLongitude(lon) {
    let value = lon;
    while (value > 180) value -= 360;
    while (value < -180) value += 360;
    return value;
}

export function normalizeCallsign(raw) {
    return String(raw || '')
        .trim()
        .toUpperCase()
        .replace(/\s+/g, '');
}

export function classifyFlight({ callsign, operator, aircraftType, categoryCode }) {
    const normalizedCallsign = normalizeCallsign(callsign);
    const operatorText = String(operator || '').toUpperCase();
    const typeText = String(aircraftType || '').toUpperCase();

    const isMilitary =
        MILITARY_CALLSIGN_PREFIXES.some((prefix) => normalizedCallsign.startsWith(prefix)) ||
        MILITARY_TYPE_PREFIXES.some((prefix) => typeText.startsWith(prefix)) ||
        /(AIR FORCE|AIRFORCE|MILITARY|NAVY|ARMY|MARINES|DEFENCE|DEFENSE|USAF|RAF)/.test(operatorText);

    if (isMilitary) return 'military';

    const isCargo =
        CARGO_CALLSIGN_PREFIXES.some((prefix) => normalizedCallsign.startsWith(prefix)) ||
        CARGO_TYPE_HINTS.some((hint) => typeText.includes(hint)) ||
        /(CARGO|FREIGHT|EXPRESS|LOGISTICS|PARCEL)/.test(operatorText);

    if (isCargo) return 'cargo';

    const looksPassenger = /^[A-Z]{2,3}\d/.test(normalizedCallsign) ||
        /(AIRLINES|AIRWAYS|JET|AIR\s)/.test(operatorText);

    if (looksPassenger) return 'passenger';

    if (categoryCode === 'A1' || categoryCode === 'A2') return 'private';

    if (!normalizedCallsign && !operatorText) return 'unknown';

    return 'private';
}

export function projectFlightPosition(longitude, latitude, headingDeg, speedMps, dtSeconds) {
    if (
        !Number.isFinite(longitude) ||
        !Number.isFinite(latitude) ||
        !Number.isFinite(headingDeg) ||
        !Number.isFinite(speedMps) ||
        speedMps <= 0
    ) {
        return { longitude, latitude };
    }

    const angularDistance = (speedMps * dtSeconds) / EARTH_RADIUS_M;
    const heading = toRadians(headingDeg);
    const lat1 = toRadians(latitude);
    const lon1 = toRadians(longitude);

    const sinLat1 = Math.sin(lat1);
    const cosLat1 = Math.cos(lat1);
    const sinAngular = Math.sin(angularDistance);
    const cosAngular = Math.cos(angularDistance);

    const lat2 = Math.asin(
        sinLat1 * cosAngular + cosLat1 * sinAngular * Math.cos(heading)
    );

    const lon2 = lon1 + Math.atan2(
        Math.sin(heading) * sinAngular * cosLat1,
        cosAngular - sinLat1 * Math.sin(lat2)
    );

    return {
        longitude: normalizeLongitude(toDegrees(lon2)),
        latitude: Math.max(-89.9, Math.min(89.9, toDegrees(lat2))),
    };
}

export function parseAdsbPayload(payload, provider) {
    if (!payload || !Array.isArray(payload.ac)) return [];

    return payload.ac
        .map((ac) => {
            const longitude = typeof ac.lon === 'number' ? ac.lon : Number(ac.lon);
            const latitude = typeof ac.lat === 'number' ? ac.lat : Number(ac.lat);
            if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return null;

            const baroFeet = typeof ac.alt_baro === 'number' ? ac.alt_baro : null;
            const geomFeet = typeof ac.alt_geom === 'number' ? ac.alt_geom : null;
            const altitudeM = Number.isFinite(baroFeet)
                ? baroFeet * FEET_TO_METERS
                : Number.isFinite(geomFeet)
                    ? geomFeet * FEET_TO_METERS
                    : 10000;

            const onGround = ac.alt_baro === 'ground' || (Number.isFinite(geomFeet) && geomFeet < 120);
            if (onGround) return null;

            const speedKnots = typeof ac.gs === 'number' ? ac.gs : Number(ac.gs);
            const headingDeg = typeof ac.track === 'number' ? ac.track : Number(ac.track);
            const callsign = String(ac.flight || ac.hex || 'UNKNOWN').trim();
            const operator = ac.ownOp || ac.desc || 'Unknown';

            const parsedFlight = {
                id: String(ac.hex || `${longitude}:${latitude}`).toLowerCase(),
                callsign,
                operator,
                origin: operator,
                registration: ac.r || 'N/A',
                aircraftType: ac.t || ac.desc || 'N/A',
                categoryCode: ac.category || 'N/A',
                provider,
                longitude,
                latitude,
                altitudeM,
                velocityMps: Number.isFinite(speedKnots) ? speedKnots * KNOTS_TO_MPS : 0,
                headingDeg: Number.isFinite(headingDeg) ? headingDeg : 0,
            };

            return {
                ...parsedFlight,
                flightClass: classifyFlight(parsedFlight),
            };
        })
        .filter(Boolean);
}

export function createPlaneIconDataUri() {
    const canvas = document.createElement('canvas');
    canvas.width = 28;
    canvas.height = 28;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.translate(14, 14);
    ctx.fillStyle = '#00b4ff';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 1.2;

    ctx.beginPath();
    ctx.moveTo(0, -10);
    ctx.lineTo(2.6, 2.4);
    ctx.lineTo(8.2, 6.5);
    ctx.lineTo(7.2, 8.1);
    ctx.lineTo(1.3, 5.6);
    ctx.lineTo(1.3, 10.5);
    ctx.lineTo(-1.3, 10.5);
    ctx.lineTo(-1.3, 5.6);
    ctx.lineTo(-7.2, 8.1);
    ctx.lineTo(-8.2, 6.5);
    ctx.lineTo(-2.6, 2.4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    return canvas.toDataURL('image/png');
}

export const BASE_AIRCRAFT_SOURCES = [
    { url: API_URLS.ADSB_LOL_GLOBAL, parser: (payload) => parseAdsbPayload(payload, 'ADS-B.lol') },
];

export const CORE_REGIONAL_AIR_ZONES = [
    { id: 'INDIA_NORTH', lat: 28.6, lon: 77.2, radiusNm: 900 },
    { id: 'INDIA_SOUTH', lat: 13.0, lon: 80.2, radiusNm: 900 },
    { id: 'EUROPE_CORE', lat: 50.0, lon: 10.0, radiusNm: 1200 },
    { id: 'N_AMERICA', lat: 39.0, lon: -97.0, radiusNm: 1700 },
    { id: 'S_AMERICA', lat: -15.0, lon: -60.0, radiusNm: 1400 },
    { id: 'EAST_ASIA', lat: 35.7, lon: 116.8, radiusNm: 1400 },
    { id: 'SE_ASIA', lat: 6.8, lon: 103.5, radiusNm: 1200 },
    { id: 'AFRICA', lat: 2.0, lon: 20.0, radiusNm: 1700 },
    { id: 'OCEANIA', lat: -24.0, lon: 134.0, radiusNm: 1500 },
];

export const ROTATING_REGIONAL_AIR_ZONES = [
    { id: 'INDIA', lat: 22.6, lon: 79.0, radiusNm: 1700 },
    { id: 'MIDDLE_EAST', lat: 25.2, lon: 46.8, radiusNm: 1700 },
    { id: 'EAST_ASIA', lat: 35.7, lon: 116.8, radiusNm: 2000 },
    { id: 'SE_ASIA', lat: 6.8, lon: 103.5, radiusNm: 1700 },
    { id: 'AFRICA_NORTH', lat: 25.3, lon: 15.0, radiusNm: 1900 },
    { id: 'AFRICA_SOUTH', lat: -18.0, lon: 24.0, radiusNm: 1900 },
    { id: 'S_AMERICA', lat: -15.0, lon: -60.0, radiusNm: 2300 },
    { id: 'OCEANIA', lat: -24.0, lon: 134.0, radiusNm: 2200 },
    { id: 'NORTH_ATLANTIC', lat: 45.0, lon: -30.0, radiusNm: 1700 },
];

export function buildRegionalPointSources(zones) {
    return zones.flatMap((zone) => {
        const queryRadius = Math.min(250, zone.radiusNm);
        const suffix = `${zone.lat}/${zone.lon}/${queryRadius}`;
        return [
            {
                url: `https://api.airplanes.live/v2/point/${suffix}`,
                parser: (payload) => parseAdsbPayload(payload, `Airplanes.live ${zone.id}`),
            },
            {
                url: `https://api.adsb.lol/v2/point/${suffix}`,
                parser: (payload) => parseAdsbPayload(payload, `ADS-B.lol ${zone.id}`),
            },
        ];
    });
}

export function getRotatingZones(cycleIndex) {
    if (!ROTATING_REGIONAL_AIR_ZONES.length) return [];
    const zones = [];
    const start = (cycleIndex * ROTATING_REGION_BATCH_SIZE) % ROTATING_REGIONAL_AIR_ZONES.length;
    for (let i = 0; i < ROTATING_REGION_BATCH_SIZE; i += 1) {
        const idx = (start + i) % ROTATING_REGIONAL_AIR_ZONES.length;
        zones.push(ROTATING_REGIONAL_AIR_ZONES[idx]);
    }
    return zones;
}

export function getAircraftRenderBudget(activeShader, cameraHeightM) {
    const isGodMode = activeShader === 'GOD';
    if (cameraHeightM > 9000000) return isGodMode ? 1400 : 4200;
    if (cameraHeightM > 3000000) return isGodMode ? 2600 : 7800;
    return isGodMode ? 4200 : MAX_RENDERED_AIRCRAFT;
}

export function downsampleFlightsForRender(flights, maxCount) {
    if (!Array.isArray(flights) || flights.length <= maxCount) return flights;
    const step = Math.max(1, Math.ceil(flights.length / maxCount));
    const sampled = [];
    for (let i = 0; i < flights.length && sampled.length < maxCount; i += step) {
        sampled.push(flights[i]);
    }
    return sampled;
}
