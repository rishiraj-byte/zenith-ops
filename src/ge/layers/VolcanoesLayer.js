import { zfetch } from '../netshim.js';
import { API_URLS, POLL_INTERVALS } from '../constants/dataSources.js';

export const REQUEST_TIMEOUT_MS = 12000;
export const MAX_ITEMS = 450;

export function stripHtml(text) {
    const raw = String(text || '');
    return raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function parseGeorssPoint(itemNode) {
    if (!itemNode) return null;
    const pointNode =
        itemNode.querySelector('georss\\:point') ||
        itemNode.querySelector('point') ||
        itemNode.getElementsByTagName('georss:point')?.[0];
    const raw = pointNode?.textContent?.trim();
    if (!raw) return null;
    const [latRaw, lngRaw] = raw.split(/\s+/);
    const lat = Number.parseFloat(latRaw);
    const lng = Number.parseFloat(lngRaw);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return { lat, lng };
}

export function parseWeeklyVolcanoFeed(xmlText) {
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(String(xmlText || ''), 'application/xml');
    const parseError = xmlDoc.querySelector('parsererror');
    if (parseError) {
        throw new Error('Invalid volcano XML payload');
    }

    const items = Array.from(xmlDoc.getElementsByTagName('item'));
    return items
        .map((item) => {
            const point = parseGeorssPoint(item);
            if (!point) return null;

            const title = item.querySelector('title')?.textContent?.trim() || 'Volcanic Activity';
            const description = stripHtml(item.querySelector('description')?.textContent || '');
            const link = item.querySelector('link')?.textContent?.trim() || API_URLS.VOLCANO_WEEKLY_RSS;
            const guid = item.querySelector('guid')?.textContent?.trim() || '';
            const pubDateRaw = item.querySelector('pubDate')?.textContent?.trim() || '';
            const pubTs = Date.parse(pubDateRaw);
            const published = Number.isFinite(pubTs) ? new Date(pubTs).toISOString() : 'N/A';

            const idSeed = guid || `${title}-${pubDateRaw}-${point.lat}-${point.lng}`;
            const id = idSeed.replace(/[^a-zA-Z0-9_.-]/g, '_');

            return {
                id,
                name: title,
                lat: point.lat,
                lng: point.lng,
                published,
                summary: description || 'No summary available.',
                source: 'Smithsonian GVP / USGS Weekly Volcanic Activity Report',
                reference: link,
            };
        })
        .filter(Boolean)
        .slice(0, MAX_ITEMS);
}

export function createVolcanoIcon() {
    const canvas = document.createElement('canvas');
    canvas.width = 34;
    canvas.height = 34;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.clearRect(0, 0, 34, 34);
    ctx.beginPath();
    ctx.arc(17, 17, 11.2, 0, Math.PI * 2);
    ctx.fillStyle = '#ff4d4d33';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ff4d4d';
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('VO', 17, 17);

    return canvas.toDataURL('image/png');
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
