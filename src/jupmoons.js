// Jupiter's Galilean moons — Meeus, "Astronomical Algorithms" ch. 44, low-accuracy method
// (constants as implemented in the MIT-licensed Rust crate `astro`, src/planet/jupiter/moon.rs).
// X, Y are apparent rectangular coordinates in Jupiter EQUATORIAL RADII:
//   X positive to the WEST of Jupiter, Y positive to the NORTH (Jupiter's equator frame).
// Meeus quotes this method as good to a few hundredths of a Jupiter radius for display purposes.
const D2R = Math.PI / 180;
export const MOONS = [
  { id: 'io', name: 'Io' }, { id: 'europa', name: 'Europa' }, { id: 'ganymede', name: 'Ganymede' }, { id: 'callisto', name: 'Callisto' },
];

export function galileanMoons(date) {
  const JD = date.getTime() / 86400000 + 2440587.5;
  const d = JD - 2451545.0;
  const V = (172.74 + 0.00111588 * d) * D2R;
  const M = (357.529 + 0.9856003 * d) * D2R;
  const N = (20.02 + 0.0830853 * d + 0.329 * Math.sin(V)) * D2R;
  const J = (66.115 + 0.9025179 * d - 0.329 * Math.sin(V)) * D2R;
  const A = (1.915 * Math.sin(M) + 0.02 * Math.sin(2 * M)) * D2R;
  const B = (5.555 * Math.sin(N) + 0.168 * Math.sin(2 * N)) * D2R;
  const K = J + A - B;
  const R = 1.00014 - 0.01671 * Math.cos(M) - 0.00014 * Math.cos(2 * M);
  const r = 5.20872 - 0.25208 * Math.cos(N) - 0.00611 * Math.cos(2 * N);
  const delta = Math.sqrt(r * r + R * R - 2 * r * R * Math.cos(K));
  const psi = Math.asin((R * Math.sin(K)) / delta);
  const t = d - delta / 173;
  const pb = psi - B;
  const u1 = (163.8069 + 203.4058646 * t) * D2R + pb;
  const u2 = (358.414 + 101.2916335 * t) * D2R + pb;
  const u3 = (5.7176 + 50.234518 * t) * D2R + pb;
  const u4 = (224.8092 + 21.48798 * t) * D2R + pb;
  const G = (331.18 + 50.310482 * t) * D2R;
  const H = (87.45 + 21.569231 * t) * D2R;
  const corr = [0.473 * Math.sin(2 * (u1 - u2)), 1.065 * Math.sin(2 * (u2 - u3)), 0.165 * Math.sin(G), 0.843 * Math.sin(H)];
  const rad = [5.9057 - 0.0244 * Math.cos(2 * (u1 - u2)), 9.3966 - 0.0882 * Math.cos(2 * (u2 - u3)), 14.9883 - 0.0216 * Math.cos(G), 26.3627 - 0.1939 * Math.cos(H)];
  const lambda = (34.35 + 0.083091 * d + 0.329 * Math.sin(V)) * D2R + B;
  const Ds = 3.12 * Math.sin(lambda + 42.8 * D2R) * D2R;
  const De = Ds - (2.22 * Math.sin(psi) * Math.cos(lambda + 22 * D2R) + (1.3 * (r - delta) * Math.sin(lambda - 100.5 * D2R)) / delta) * D2R;
  const us = [u1, u2, u3, u4];
  return {
    deltaAU: delta,
    semidiamArcsec: (1.6375 * 60) / delta, // apparent equatorial radius of Jupiter
    De: De / D2R,
    moons: MOONS.map((m, i) => {
      const u = us[i] + corr[i] * D2R;
      const X = rad[i] * Math.sin(u), Y = -rad[i] * Math.cos(u) * Math.sin(De);
      // u is counted from inferior conjunction: with Y = −r·cos u·sin De, the far half of the orbit (cos u < 0)
      // appears on the side of the Earth's jovicentric latitude, i.e. behind Jupiter.
      const behind = Math.cos(u) < 0;
      const hidden = behind && Math.hypot(X, Y / 0.935) < 1; // occulted by the (oblate) disc
      const transit = !behind && Math.hypot(X, Y / 0.935) < 1;
      return { ...m, X, Y, r: rad[i], behind, hidden, transit };
    }),
  };
}

// Sky offsets of each moon from Jupiter, in degrees, along ecliptic longitude (east +) and latitude (north +).
// APPROXIMATION: Jupiter's equator is treated as parallel to the ecliptic (they differ by ~2°),
// so a moon's offset is rotated by at most ~2° — far below what the AR view can show.
export function moonOffsetsEcliptic(date) {
  const g = galileanMoons(date), s = g.semidiamArcsec / 3600;
  return { ...g, offsets: g.moons.map((m) => ({ ...m, dLonCosLat: -m.X * s, dLat: m.Y * s })) };
}
