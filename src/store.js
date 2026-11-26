// One shared state for every view. A selection made in any view is the selection in all views.
const LS_KEY = 'zops.settings.v1';

const defaults = {
  paneA: 'globe',          // 'ar' | 'flat' | 'globe'
  paneB: 'ar',
  split: false,
  layers: { sats: true, aircraft: true, storms: true, quakes: true, stars: true, constellations: true, planets: true, night: true, borders: true, labels: true, launches: true, fireballs: true, dso: true, meteors: true, drones: false, events: true, transients: true },
  satGroup: 'visual',
  starMag: 5.0,
  fovV: 60,                // AR vertical field of view (deg)
  headingOffset: 0,        // AR compass correction (deg), set by Align
  utc: false,
  manualLocation: null,    // {lat, lon} chosen by the user
  geLayers: {},            // GodsEye layer toggles
  flatProj: 'mercator',    // 'mercator' (tiles) | 'equirect'
  base: 'vector',          // 'vector' | 'satellite'
  overlays: { radar: false, viirs: false },
  viirsDate: null,
  shader: 'DEFAULT',
  flightFilter: { passenger: true, cargo: true, military: true, private: true, unknown: true },
  aisKey: '',
  arRegion: 'hemisphere',  // Zenith "sky loading region": full | hemisphere | facing | cone
  lm: 5.5,                 // limiting magnitude for meteor rates
  keys: { youtube: '', guardian: '', firebaseUrl: '', cacheSecret: '' }, // optional GodsEye keys (local only)
  cityRadius: 500,         // CITY 3D load radius (m)
  arMode: 'camera',        // AR projection: camera (perspective) | fisheye (whole sky) | pano (360° strip)
  wxMode: null,            // weather overlay field on the maps (null = off)
  cityTraffic: true,       // CITY 3D simulated traffic particles
  ai: { mode: 'auto', zadienUrl: '', zadienToken: '', zadienKind: 'auto', zadienModel: '', localUrl: 'http://127.0.0.1:11434', localModel: '' }, // assistant brains
};

function load() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      return { ...defaults, ...s, layers: { ...defaults.layers, ...(s.layers || {}) }, keys: { ...defaults.keys, ...(s.keys || {}) }, ai: { ...defaults.ai, ...(s.ai || {}) } };
    }
  } catch (_) { /* storage blocked */ }
  return JSON.parse(JSON.stringify(defaults));
}

export const S = {
  ...load(),
  observer: { lat: 20.5937, lon: 78.9629, alt: 0, src: 'default' }, // India centroid until GPS answers
  sel: null,              // { kind, id }
  focus: null,            // last "show on map/globe" request: { kind, id, t }
  data: { sats: [], aircraft: [], storms: [], quakes: [], bodies: [], stars: null, layers: {}, drones: [], jmoons: [] },
  log: [],
  status: {},             // feed -> { state, t, n, src, msg }
  activePanes: new Set(),
};

export function saveSettings() {
  const keys = ['paneA', 'paneB', 'paneC', 'split', 'god', 'godPrev', 'layers', 'satGroup', 'starMag', 'fovV', 'headingOffset', 'utc', 'manualLocation', 'geLayers', 'flatProj', 'base', 'overlays', 'viirsDate', 'shader', 'flightFilter', 'aisKey', 'arRegion', 'lm', 'keys', 'cityRadius', 'cityTraffic', 'arMode', 'wxMode', 'ai'];
  const o = {};
  keys.forEach((k) => (o[k] = S[k]));
  if (o.ai) { o.ai = { ...o.ai }; delete o.ai._kind; delete o.ai._kindFor; }
  try { localStorage.setItem(LS_KEY, JSON.stringify(o)); } catch (_) { /* ignore */ }
}

const subs = new Map();
export function on(topic, fn) {
  if (!subs.has(topic)) subs.set(topic, new Set());
  subs.get(topic).add(fn);
  return () => subs.get(topic).delete(fn);
}
export function emit(topic, payload) {
  (subs.get(topic) || []).forEach((fn) => { try { fn(payload); } catch (e) { console.error(topic, e); } });
  if (topic !== '*') (subs.get('*') || []).forEach((fn) => { try { fn(topic, payload); } catch (e) { console.error(e); } });
}

export function setStatus(feed, state, extra = {}) {
  S.status[feed] = { ...(S.status[feed] || {}), state, t: Date.now(), ...extra };
  emit('status', feed);
}

export function select(kind, id) {
  S.sel = kind ? { kind, id: String(id) } : null;
  emit('sel');
}

export function focusOn(kind, id) {
  S.focus = { kind, id: String(id), t: Date.now() };
  emit('focus');
}

// Resolve the current selection to a live object (positions change every frame).
export function findEntity(kind, id) {
  const d = S.data;
  switch (kind) {
    case 'sat': return d.sats.find((x) => x.id === id) || null;
    case 'aircraft': return d.aircraft.find((x) => x.id === id) || null;
    case 'storm': return d.storms.find((x) => x.id === id) || null;
    case 'quake': return d.quakes.find((x) => x.id === id) || null;
    case 'body': return d.bodies.find((x) => x.id === id) || null;
    case 'star': return d.stars ? d.stars.list.find((x) => x.id === id) || null : null;
    case 'ge': { const layer = id.split(':')[0]; return (d.layers[layer]?.items || []).find((x) => x.id === id) || null; }
    case 'launch': return (S.sky?.launches || []).find((x) => x.id === id) || null;
    case 'fireball': return (S.sky?.fireballs || []).find((x) => x.id === id) || null;
    case 'neo': return (S.sky?.neo || []).find((x) => x.id === id) || null;
    case 'dso': return (S.sky?.messier || []).find((x) => x.id === id) || null;
    case 'shower': return (S.meteors?.active || []).find((x) => x.id === id) || null;
    case 'drone': return (d.drones || []).find((x) => x.id === id) || null;
    case 'jmoon': return (d.jmoons || []).find((x) => x.id === id) || null;
    case 'event': return (d.events || []).find((x) => x.id === id) || null;
    case 'transient': return (S.stellar?.transients || []).find((x) => x.id === id) || null;
    default: return null;
  }
}
export const selected = () => (S.sel ? findEntity(S.sel.kind, S.sel.id) : null);
