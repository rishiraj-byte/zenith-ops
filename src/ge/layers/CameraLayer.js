const Cesium = { Color: { fromCssColorString: (c) => ({ css: c, withAlpha: (a) => ({ css: c, alpha: a }) }) }, Cartesian3: { fromDegrees: (lon, lat, h) => ({ lon, lat, h }) }, VerticalOrigin: { BOTTOM: 1, CENTER: 0 }, HorizontalOrigin: { CENTER: 0 } };
import { API_URLS } from '../constants/dataSources.js';
import { discoverAllFeeds } from '../services/feedDiscovery.js';
import {
    isContinuousLiveCameraFeed,
    mergeFeeds,
    normalize511Feeds,
    normalizeCaltransFeed,
    normalizeTflFeeds,
    prioritizeFeeds,
} from '../services/cctvFeeds';
import { isSharedCacheFresh } from '../services/sharedRuntimeCache.js';
import { readLayerCache, writeLayerCache } from '../utils/layerCache.js';
import { fetchJsonWithPolicy, fetchTextWithPolicy } from '../utils/network.js';

export const MAX_CALTRANS_CAMERAS = 2400;
export const MAX_ONTARIO_CAMERAS = 850;
export const MAX_ALBERTA_CAMERAS = 800;
export const MAX_TFL_CAMERAS = 850;
export const REQUEST_TIMEOUT_MS = 12000;
export const DEFAULT_RENDERED_CAMERAS = 6000;
export const CAMERA_CACHE_KEY = 'cctv-feeds-v4';
export const CAMERA_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

export function getCameraRenderBudget(activeShader) {
    if (activeShader === 'GOD') return 1600;
    return DEFAULT_RENDERED_CAMERAS;
}

export function downsampleFeeds(feeds, maxCount) {
    if (!Array.isArray(feeds) || feeds.length <= maxCount) return feeds;
    const step = Math.max(1, Math.ceil(feeds.length / maxCount));
    const sampled = [];
    for (let i = 0; i < feeds.length && sampled.length < maxCount; i += step) {
        sampled.push(feeds[i]);
    }
    return sampled;
}

export function createCameraIcon() {
    const canvas = document.createElement('canvas');
    canvas.width = 48;
    canvas.height = 48;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.strokeStyle = '#00ff41';
    ctx.lineWidth = 2;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.75)';
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(8, 12, 32, 20, 2);
    } else {
        ctx.rect(8, 12, 32, 20);
    }
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(24, 22, 6, 0, 2 * Math.PI);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(24, 22, 2, 0, 2 * Math.PI);
    ctx.fillStyle = '#00ff41';
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(20, 32);
    ctx.lineTo(16, 40);
    ctx.lineTo(32, 40);
    ctx.lineTo(28, 32);
    ctx.fillStyle = 'rgba(0, 255, 65, 0.55)';
    ctx.fill();
    return canvas.toDataURL();
}

export function addEntitiesToViewer(viewer, feeds, imageUrl) {
    const entities = [];
    feeds.forEach((cam) => {
        const continuousLive = Boolean(cam.continuousLive || isContinuousLiveCameraFeed(cam));
        const entity = viewer.entities.add({
            position: Cesium.Cartesian3.fromDegrees(cam.lng, cam.lat, 140),
            name: cam.name,
            billboard: {
                image: imageUrl,
                scale: 0.58,
                verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
                disableDepthTestDistance: 9000000,
            },
            properties: {
                _layerType: 'cctv',
                id: cam.id,
                city: cam.city || 'Unknown',
                provider: cam.provider || 'Public',
                latitude: cam.lat.toFixed(4),
                longitude: cam.lng.toFixed(4),
                cameraType: 'TRAFFIC',
                url: cam.url || null,
                videoUrl: cam.resolvedVideoUrl || cam.videoUrl || null,
                resolvedVideoUrl: cam.resolvedVideoUrl || null,
                fallbackUrl: cam.fallbackUrl || cam.url || null,
                detailsUrl: cam.detailsUrl || null,
                mediaType: cam.mediaType || 'image',
                mediaEnabled: true,
                streamCapable: Boolean(cam.streamCapable),
                refreshSeconds: cam.refreshSeconds || 5,
                verificationStatus: cam.verificationStatus || 'unknown',
                continuousLive,
                status: continuousLive ? 'LIVE STREAM' : (cam.url || cam.videoUrl ? 'REFRESH FEED' : 'NO FEED URL'),
            },
        });
        entities.push(entity);
    });
    return entities;
}

/**
 * CameraLayer — fetches from government APIs + dynamic discovery engine.
 * Adds Cesium billboard entities for each camera feed.
 */