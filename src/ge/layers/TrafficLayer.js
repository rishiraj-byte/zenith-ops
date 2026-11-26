import { WORLDCAMS_FEEDS } from '../constants/worldcamsFeeds.js';
import { isContinuousLiveCameraFeed } from '../services/cctvFeeds.js';

export const TRAFFIC_PATHS = [
    // North America
    [[-74.02, 40.70], [-73.99, 40.74], [-73.96, 40.77], [-73.92, 40.80]], // NYC
    [[-118.29, 34.04], [-118.25, 34.06], [-118.20, 34.08], [-118.14, 34.10]], // LA
    [[-87.70, 41.86], [-87.66, 41.88], [-87.63, 41.89], [-87.60, 41.90]], // Chicago
    [[-122.52, 37.76], [-122.46, 37.77], [-122.42, 37.78], [-122.37, 37.79]], // SF
    [[-79.42, 43.64], [-79.39, 43.66], [-79.36, 43.68], [-79.33, 43.69]], // Toronto

    // Europe
    [[-0.20, 51.49], [-0.14, 51.50], [-0.10, 51.51], [-0.05, 51.52]], // London
    [[2.27, 48.84], [2.31, 48.86], [2.35, 48.87], [2.40, 48.88]], // Paris
    [[13.34, 52.48], [13.38, 52.50], [13.42, 52.52], [13.47, 52.53]], // Berlin
    [[12.46, 41.88], [12.49, 41.89], [12.52, 41.90], [12.56, 41.91]], // Rome

    // Asia
    [[139.67, 35.64], [139.70, 35.66], [139.74, 35.68], [139.78, 35.70]], // Tokyo
    [[126.96, 37.53], [127.00, 37.54], [127.03, 37.55], [127.06, 37.56]], // Seoul
    [[116.34, 39.89], [116.38, 39.90], [116.42, 39.91], [116.46, 39.92]], // Beijing
    [[77.19, 28.60], [77.22, 28.62], [77.25, 28.64], [77.29, 28.66]], // Delhi
    [[72.82, 18.95], [72.85, 18.97], [72.88, 18.99], [72.91, 19.01]], // Mumbai

    // Middle East / Africa
    [[55.24, 25.19], [55.27, 25.21], [55.30, 25.23], [55.34, 25.25]], // Dubai
    [[31.20, 30.01], [31.23, 30.03], [31.26, 30.05], [31.30, 30.06]], // Cairo
    [[18.41, -33.94], [18.44, -33.93], [18.47, -33.92], [18.50, -33.91]], // Cape Town

    // South America / Oceania
    [[-46.67, -23.58], [-46.64, -23.56], [-46.61, -23.54], [-46.57, -23.52]], // Sao Paulo
    [[-58.47, -34.65], [-58.43, -34.63], [-58.39, -34.61], [-58.35, -34.59]], // Buenos Aires
    [[151.15, -33.90], [151.19, -33.88], [151.23, -33.86], [151.27, -33.84]], // Sydney
];

export const VEHICLES_PER_PATH = 34;
export const MAX_TRAFFIC_FEEDS = 700;
export const NORMAL_TRAFFIC_ANIMATION_INTERVAL_MS = 90;
export const GOD_MODE_TRAFFIC_ANIMATION_INTERVAL_MS = 180;
export const TRAFFIC_KEYWORDS = [
    'traffic', 'road', 'highway', 'street', 'bridge', 'airport', 'train', 'station', 'port',
];

export function getPointAlongPath(path, segmentIndex, progress) {
    const start = path[segmentIndex];
    const end = path[Math.min(segmentIndex + 1, path.length - 1)];
    const lng = start[0] + (end[0] - start[0]) * progress;
    const lat = start[1] + (end[1] - start[1]) * progress;
    return [lng, lat];
}

export function looksTrafficRelated(feed) {
    const haystack = `${feed.name || ''} ${feed.detailsUrl || ''}`.toLowerCase();
    return TRAFFIC_KEYWORDS.some((keyword) => haystack.includes(keyword));
}
