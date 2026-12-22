// Links that open the same place in other apps. Google's documented "Maps URLs" (no key needed):
// developers.google.com/maps/documentation/urls/get-started — search, directions and Street View panorama.
const f6 = (x) => Number(x).toFixed(6);
export const gmapsSearchUrl = (lat, lon, q) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q ? q : `${f6(lat)},${f6(lon)}`)}`;
export const gmapsDirUrl = (lat, lon) => `https://www.google.com/maps/dir/?api=1&destination=${f6(lat)},${f6(lon)}`;
export const gmapsPanoUrl = (lat, lon) => `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${f6(lat)},${f6(lon)}`;
export const osmUrl = (lat, lon, z = 18) => `https://www.openstreetmap.org/?mlat=${f6(lat)}&mlon=${f6(lon)}#map=${z}/${f6(lat)}/${f6(lon)}`;
