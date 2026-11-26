import { zfetch } from '../netshim.js';
import { API_URLS, POLL_INTERVALS } from '../constants/dataSources.js';

export const REQUEST_TIMEOUT_MS = 12000;
export const MAX_BUOYS = 3200;

export function parseNumber(value) {
    if (value === undefined || value === null) return null;
    const raw = String(value).trim();
    if (!raw || raw === 'MM') return null;
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) ? parsed : null;
}

export function toIsoTimestamp(parts) {
    const [year, month, day, hour, minute] = parts.map((value) =>
        Number.parseInt(String(value), 10)
    );
    if (
        !Number.isFinite(year) ||
        !Number.isFinite(month) ||
        !Number.isFinite(day) ||
        !Number.isFinite(hour) ||
        !Number.isFinite(minute)
    ) {
        return 'N/A';
    }
    const utc = new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
    return utc.toISOString();
}

export function buildBuoyStyle(windSpeedMs) {
    if (!Number.isFinite(windSpeedMs)) {
        return { color: '#38bdf8', code: 'BY' };
    }
    if (windSpeedMs >= 20) return { color: '#ef4444', code: 'HV' };
    if (windSpeedMs >= 12) return { color: '#f97316', code: 'GW' };
    if (windSpeedMs >= 8) return { color: '#eab308', code: 'MW' };
    return { color: '#38bdf8', code: 'BY' };
}

export function createBuoyIcon(style) {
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
    ctx.fillText(style.code, 17, 17);

    return canvas.toDataURL('image/png');
}

export function normalizeBuoyRows(rawText) {
    const lines = String(rawText || '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .filter((line) => !line.startsWith('#'));

    const results = [];
    for (const line of lines) {
        const cols = line.split(/\s+/);
        if (cols.length < 22) continue;

        const station = cols[0];
        const lat = parseNumber(cols[1]);
        const lng = parseNumber(cols[2]);
        if (!station || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;

        const windDir = parseNumber(cols[8]);
        const windSpeed = parseNumber(cols[9]);
        const gust = parseNumber(cols[10]);
        const waveHeight = parseNumber(cols[11]);
        const dominantPeriod = parseNumber(cols[12]);
        const averagePeriod = parseNumber(cols[13]);
        const meanWaveDir = parseNumber(cols[14]);
        const pressure = parseNumber(cols[15]);
        const pressureTendency = parseNumber(cols[16]);
        const airTemp = parseNumber(cols[17]);
        const waterTemp = parseNumber(cols[18]);
        const dewPoint = parseNumber(cols[19]);
        const visibility = parseNumber(cols[20]);
        const tide = parseNumber(cols[21]);
        const style = buildBuoyStyle(windSpeed);

        results.push({
            id: station,
            name: `Buoy ${station}`,
            lat,
            lng,
            timestamp: toIsoTimestamp(cols.slice(3, 8)),
            windDirection: Number.isFinite(windDir) ? `${Math.round(windDir)}°` : 'N/A',
            windSpeed: Number.isFinite(windSpeed) ? `${windSpeed.toFixed(1)} m/s` : 'N/A',
            gust: Number.isFinite(gust) ? `${gust.toFixed(1)} m/s` : 'N/A',
            waveHeight: Number.isFinite(waveHeight) ? `${waveHeight.toFixed(1)} m` : 'N/A',
            dominantWavePeriod: Number.isFinite(dominantPeriod) ? `${Math.round(dominantPeriod)} s` : 'N/A',
            averageWavePeriod: Number.isFinite(averagePeriod) ? `${Math.round(averagePeriod)} s` : 'N/A',
            meanWaveDirection: Number.isFinite(meanWaveDir) ? `${Math.round(meanWaveDir)}°` : 'N/A',
            pressure: Number.isFinite(pressure) ? `${pressure.toFixed(1)} hPa` : 'N/A',
            pressureTendency: Number.isFinite(pressureTendency) ? `${pressureTendency.toFixed(1)} hPa` : 'N/A',
            airTemp: Number.isFinite(airTemp) ? `${airTemp.toFixed(1)} °C` : 'N/A',
            waterTemp: Number.isFinite(waterTemp) ? `${waterTemp.toFixed(1)} °C` : 'N/A',
            dewPoint: Number.isFinite(dewPoint) ? `${dewPoint.toFixed(1)} °C` : 'N/A',
            visibility: Number.isFinite(visibility) ? `${visibility.toFixed(1)} nmi` : 'N/A',
            tide: Number.isFinite(tide) ? `${tide.toFixed(2)} ft` : 'N/A',
            source: 'NOAA NDBC',
            reference: `https://www.ndbc.noaa.gov/station_page.php?station=${encodeURIComponent(station)}`,
            style,
        });
    }

    return results.slice(0, MAX_BUOYS);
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
