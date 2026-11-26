// Left-rail categories: every layer of Zenith Ops (GodsEye + Zenith + Storm Ops) grouped the way an
// operator thinks about them. Each item is "ge:<GodsEye layer id>" or "z:<Zenith layer key>".
import { S } from './store.js';
import { LAYER_DEFS, NATIVE } from './gelayers.js';

export const CATS = {
  air: { title: 'Air', items: ['ge:aircraft', 'z:drones', 'ge:airports', 'ge:airspace', 'ge:aviationHazards', 'ge:metar'] },
  space: { title: 'Space', items: ['ge:satellites', 'z:launches', 'z:fireballs', 'ge:spaceWeather', 'ge:solarFlares'] },
  sea: { title: 'Sea', items: ['ge:maritime', 'ge:oceanBuoys'] },
  earth: { title: 'Earth', items: ['ge:seismic', 'ge:seismicStations', 'ge:volcanoes', 'ge:fireHotspots', 'z:storms', 'ge:hazards', 'ge:disasters', 'ge:weatherAlerts', 'ge:weather', 'ge:airQuality'] },
  mil: { title: 'Military', items: ['z:events', 'ge:conflicts', 'ge:militaryActivity', 'ge:militaryBases', 'ge:forbiddenZones'] },
  infra: { title: 'Infrastructure', items: ['ge:powerGrid', 'ge:cctv', 'ge:traffic'] },
  sky: { title: 'Sky', items: ['z:planets', 'z:stars', 'z:constellations', 'z:dso', 'z:meteors', 'z:transients'] },
};

export const Z_DEFS = {
  drones: { label: 'Drones (Remote ID)', icon: '⌖', color: '#34d399', description: 'Drones broadcasting Remote ID over Bluetooth near you. Android app only.' },
  launches: { label: 'Rocket launches', icon: '⇡', color: '#c084fc', description: 'Upcoming launches and their pads (Launch Library 2).' },
  fireballs: { label: 'Fireballs', icon: '✺', color: '#ffd60a', description: 'Bright meteors detected by US government sensors (JPL CNEOS).' },
  storms: { label: 'Cyclones and storms', icon: '◎', color: '#ff6b6b', description: 'Active tropical cyclones and severe storms (NASA EONET + GDACS) with tracks.' },
  planets: { label: 'Sun, Moon and planets', icon: '☉', color: '#ffd54a', description: 'Live positions, phases, rise and set times.' },
  stars: { label: 'Stars', icon: '✦', color: '#ffffff', description: 'Bright stars in the AR sky (Hipparcos-based catalogue).' },
  constellations: { label: 'Constellations', icon: '⋰', color: '#78b4ff', description: 'Constellation lines in the AR sky.' },
  dso: { label: 'Messier objects', icon: '◌', color: '#c8aaff', description: 'Galaxies, nebulae and clusters from the Messier catalogue.' },
  meteors: { label: 'Meteor radiants', icon: '☄', color: '#7dd3fc', description: 'Radiants of the meteor showers active tonight (IMO 2026).' },
  events: { label: 'Live events (news + alerts)', icon: '◆', color: '#ff7a2e', description: 'Conflicts, attacks, accidents and disasters from GDELT news (place guessed from the headline) and critical alerts, ranked 1–5. Open the Events tab for the full board.' },
  transients: { label: 'Novae and supernovae', icon: '✶', color: '#ff5cf0', description: 'Exploding and flaring stars reported to the IAU Central Bureau (CBAT), marked in the AR sky.' },
  night: { label: 'Day and night', icon: '◐', color: '#556', description: 'Shade the night side of the Earth.' },
  borders: { label: 'Borders', icon: '▭', color: '#777', description: 'Country borders on the maps.' },
  labels: { label: 'Labels', icon: 'A', color: '#aaa', description: 'Names next to objects.' },
};

const Z_STATUS = { drones: 'drones', launches: 'launches', fireballs: 'fireballs', storms: 'storms', stars: 'stars', events: 'events', transients: 'stellar' };
const Z_COUNT = {
  drones: () => (S.data.drones || []).length,
  launches: () => (S.sky?.launches || []).length,
  fireballs: () => (S.sky?.fireballs || []).length,
  storms: () => S.data.storms.filter((x) => !x.past).length,
  planets: () => S.data.bodies.length,
  dso: () => (S.sky?.messier || []).length,
  meteors: () => (S.meteors?.active || []).length,
  events: () => (S.data.events || []).length,
  transients: () => (S.stellar?.transients || []).filter((t) => t.hasPos).length,
};

const GE_LABELS = { aircraft: 'Aircraft', satellites: 'Satellites', seismic: 'Earthquakes', airports: 'Airports', hazards: 'Natural hazards', disasters: 'Disaster alerts', conflicts: 'Conflicts', maritime: 'Ships and ports', oceanBuoys: 'Ocean buoys', volcanoes: 'Volcanoes', spaceWeather: 'Space weather', metar: 'Airport weather (METAR)', fireHotspots: 'Fire hotspots', aviationHazards: 'Air hazards', solarFlares: 'Solar flares', seismicStations: 'Seismic stations', weather: 'Weather grid', airQuality: 'Air quality', powerGrid: 'Power grid', cctv: 'CCTV cameras', traffic: 'Traffic cameras', militaryActivity: 'Military activity', militaryBases: 'Military bases', forbiddenZones: 'No-go zones', airspace: 'Restricted airspace', weatherAlerts: 'Weather alerts' };
export function itemDef(item) {
  const [t, id] = item.split(':');
  if (t === 'ge') { const d = LAYER_DEFS[id] || {}; return { id, ge: true, label: GE_LABELS[id] || id, icon: d.icon || '•', color: d.color || '#aaa', description: d.description || '' }; }
  return { id, ge: false, ...(Z_DEFS[id] || { label: id, icon: '•', color: '#aaa', description: '' }) };
}

export function itemOn(item) {
  const [t, id] = item.split(':');
  if (t === 'z') return !!S.layers[id];
  const nat = NATIVE[id];
  return nat ? !!S.layers[nat] : !!S.geLayers[id];
}

export function itemStatus(item) {
  const [t, id] = item.split(':');
  if (t === 'z') return Z_STATUS[id] ? S.status[Z_STATUS[id]] || null : { state: 'ok', local: true }; // computed on this device
  const nat = NATIVE[id];
  return nat ? S.status[nat] || null : S.status['ge:' + id] || null;
}

export function itemCount(item) {
  const [t, id] = item.split(':');
  if (t === 'z') return Z_COUNT[id] ? Z_COUNT[id]() : null;
  const nat = NATIVE[id];
  if (nat === 'aircraft') return S.data.aircraft.length;
  if (nat === 'sats') return S.data.sats.length;
  if (nat === 'quakes') return S.data.quakes.length;
  const L = S.data.layers[id];
  return L?.items ? L.items.length : null;
}

// lamp + total count for a rail key
export function catSummary(cat) {
  let on = 0, n = 0, err = false;
  for (const it of CATS[cat].items) {
    if (!itemOn(it)) continue;
    on++; const c = itemCount(it); if (c) n += c;
    if (itemStatus(it)?.state === 'error') err = true;
  }
  return { on, n, err };
}

export const shortCount = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'k' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n));
