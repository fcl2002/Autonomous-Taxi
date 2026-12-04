// Vehicle map (local meters) <-> lng/lat, from two points measured in both frames (calibration.json).
// The local frame is a rigid metric map, so a similarity transform (rotation + uniform scale + shift) fits it.
type LngLat = [number, number];
type Point = { local: [number, number]; lngLat: LngLat };

const EARTH_RADIUS = 6371000;
const RAD = Math.PI / 180;

export function fitCalibration([p1, p2]: Point[]) {
  // East/north meters around p1 (equirectangular, same approximation as the app's meters()).
  const cosLat = Math.cos(p1.lngLat[1] * RAD);
  const toEN = ([lng, lat]: LngLat): [number, number] => [
    (lng - p1.lngLat[0]) * RAD * cosLat * EARTH_RADIUS,
    (lat - p1.lngLat[1]) * RAD * EARTH_RADIUS,
  ];
  const fromEN = ([e, n]: [number, number]): LngLat => [
    p1.lngLat[0] + e / (RAD * cosLat * EARTH_RADIUS),
    p1.lngLat[1] + n / (RAD * EARTH_RADIUS),
  ];
  // Complex numbers: w = a*z + b maps local z onto east/north w, exactly through both points.
  const [z1, z2, w1, w2] = [p1.local, p2.local, toEN(p1.lngLat), toEN(p2.lngLat)];
  const [dzx, dzy, dwx, dwy] = [z2[0] - z1[0], z2[1] - z1[1], w2[0] - w1[0], w2[1] - w1[1]];
  const d = dzx * dzx + dzy * dzy;
  if (d === 0) throw new Error("calibration points must differ");
  const [ar, ai] = [(dwx * dzx + dwy * dzy) / d, (dwy * dzx - dwx * dzy) / d];
  const [br, bi] = [w1[0] - (ar * z1[0] - ai * z1[1]), w1[1] - (ar * z1[1] + ai * z1[0])];
  const m = ar * ar + ai * ai;

  return {
    /** Should be close to 1; far from it means the two points don't describe the same places. */
    scale: Math.sqrt(m),
    toLngLat: ([x, y]: [number, number]): LngLat => fromEN([ar * x - ai * y + br, ar * y + ai * x + bi]),
    toLocal: (lngLat: LngLat): [number, number] => {
      const [e, n] = toEN(lngLat);
      const [u, v] = [e - br, n - bi];
      return [(u * ar + v * ai) / m, (v * ar - u * ai) / m];
    },
  };
}
