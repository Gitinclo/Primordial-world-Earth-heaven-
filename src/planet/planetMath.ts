export interface Vec3d {
  x: number;
  y: number;
  z: number;
}

export interface PlanetConfig {
  /** 1,000,000 km diameter => 500,000 km radius (5e8 meters). */
  radiusMeters: number;
  gravityMps2: number;
  voxelSizeMeters: number;
  worldSeed: number;
}

export const DEFAULT_PLANET_CONFIG: PlanetConfig = {
  radiusMeters: 500_000_000,
  gravityMps2: 9.80665,
  voxelSizeMeters: 1.0,
  worldSeed: 2026,
};

export interface CubeFaceBasis {
  id: number;
  name: string;
  normal: Vec3d;
  axisU: Vec3d; // Guaranteed: cross(axisU, axisV) === normal (outward CCW)
  axisV: Vec3d;
}

export const CUBE_FACES: readonly CubeFaceBasis[] = [
  { id: 0, name: '+X East', normal: { x: 1, y: 0, z: 0 }, axisU: { x: 0, y: 0, z: -1 }, axisV: { x: 0, y: 1, z: 0 } },
  { id: 1, name: '-X West', normal: { x: -1, y: 0, z: 0 }, axisU: { x: 0, y: 0, z: 1 }, axisV: { x: 0, y: 1, z: 0 } },
  { id: 2, name: '+Y North', normal: { x: 0, y: 1, z: 0 }, axisU: { x: 1, y: 0, z: 0 }, axisV: { x: 0, y: 0, z: -1 } },
  { id: 3, name: '-Y South', normal: { x: 0, y: -1, z: 0 }, axisU: { x: 1, y: 0, z: 0 }, axisV: { x: 0, y: 0, z: 1 } },
  { id: 4, name: '+Z Front', normal: { x: 0, y: 0, z: 1 }, axisU: { x: 1, y: 0, z: 0 }, axisV: { x: 0, y: 1, z: 0 } },
  { id: 5, name: '-Z Back', normal: { x: 0, y: 0, z: -1 }, axisU: { x: -1, y: 0, z: 0 }, axisV: { x: 0, y: 1, z: 0 } },
];

export function add3(a: Vec3d, b: Vec3d): Vec3d {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function sub3(a: Vec3d, b: Vec3d): Vec3d {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scale3(v: Vec3d, s: number): Vec3d {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

export function dot3(a: Vec3d, b: Vec3d): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function cross3(a: Vec3d, b: Vec3d): Vec3d {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function lengthSq3(v: Vec3d): number {
  return v.x * v.x + v.y * v.y + v.z * v.z;
}

export function length3(v: Vec3d): number {
  return Math.hypot(v.x, v.y, v.z);
}

export function normalized3(v: Vec3d): Vec3d {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len <= 1e-18) {
    return { x: 0, y: 1, z: 0 };
  }
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

export function clamp(val: number, lo: number, hi: number): number {
  return val < lo ? lo : val > hi ? hi : val;
}

/** Low-distortion Everitt elliptical-cube projection: [-1, 1]^3 -> unit sphere. */
export function cubeToUnitSphere(x: number, y: number, z: number): Vec3d {
  const x2 = x * x;
  const y2 = y * y;
  const z2 = z * z;
  return {
    x: x * Math.sqrt(Math.max(0, 1 - 0.5 * y2 - 0.5 * z2 + (y2 * z2) / 3)),
    y: y * Math.sqrt(Math.max(0, 1 - 0.5 * z2 - 0.5 * x2 + (z2 * x2) / 3)),
    z: z * Math.sqrt(Math.max(0, 1 - 0.5 * x2 - 0.5 * y2 + (x2 * y2) / 3)),
  };
}

export function faceUVToUnitSphere(faceId: number, u: number, v: number): Vec3d {
  const f = CUBE_FACES[faceId];
  return cubeToUnitSphere(
    f.normal.x + f.axisU.x * u + f.axisV.x * v,
    f.normal.y + f.axisU.y * u + f.axisV.y * v,
    f.normal.z + f.axisU.z * u + f.axisV.z * v,
  );
}

export interface CubeFaceUV {
  faceId: number;
  u: number;
  v: number;
}

/**
 * Exact O(1) analytic inverse of cubeToUnitSphere().
 * Resolves any unit direction to its exact cube face & (u, v) in [-1, 1] at ~1e-16 precision.
 */
export function unitSphereToCubeFace(unitDir: Vec3d): CubeFaceUV {
  const ax = Math.abs(unitDir.x);
  const ay = Math.abs(unitDir.y);
  const az = Math.abs(unitDir.z);

  let faceId = 0;
  if (ax >= ay && ax >= az) {
    faceId = unitDir.x >= 0 ? 0 : 1;
  } else if (ay >= ax && ay >= az) {
    faceId = unitDir.y >= 0 ? 2 : 3;
  } else {
    faceId = unitDir.z >= 0 ? 4 : 5;
  }

  const f = CUBE_FACES[faceId];
  const aCoord = dot3(unitDir, f.axisU);
  const bCoord = dot3(unitDir, f.axisV);
  const A = aCoord * aCoord;
  const B = bCoord * bCoord;

  // Solve U^2 - (3 + 2A - 2B) U + 6A = 0, V^2 = U^2 - 2(A - B)
  const s = 3 + 2 * (A - B);
  const disc = Math.max(0, s * s - 24 * A);
  const u2 = Math.max(0, 0.5 * (s - Math.sqrt(disc)));
  const v2 = Math.max(0, u2 - 2 * (A - B));

  const uSign = aCoord < 0 ? -1 : 1;
  const vSign = bCoord < 0 ? -1 : 1;

  return {
    faceId,
    u: clamp(uSign * Math.sqrt(u2), -1, 1),
    v: clamp(vSign * Math.sqrt(v2), -1, 1),
  };
}

export interface LatLon {
  latDeg: number;
  lonDeg: number;
  mapU: number; // [0, 1] West -> East
  mapV: number; // [0, 1] North -> South
}

export function unitSphereToLatLon(dir: Vec3d): LatLon {
  const latRad = Math.asin(clamp(dir.y, -1, 1));
  const lonRad = Math.atan2(dir.z, dir.x);
  return {
    latDeg: (latRad * 180) / Math.PI,
    lonDeg: (lonRad * 180) / Math.PI,
    mapU: (lonRad + Math.PI) / (2 * Math.PI),
    mapV: 0.5 - latRad / Math.PI,
  };
}

export function worldMapUVToUnitSphere(mapU: number, mapV: number): Vec3d {
  const lon = mapU * Math.PI * 2 - Math.PI;
  const lat = (0.5 - mapV) * Math.PI;
  const cosLat = Math.cos(lat);
  return {
    x: cosLat * Math.cos(lon),
    y: Math.sin(lat),
    z: cosLat * Math.sin(lon),
  };
}

export function latLonToUnitSphere(latDeg: number, lonDeg: number): Vec3d {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const cosLat = Math.cos(lat);
  return {
    x: cosLat * Math.cos(lon),
    y: Math.sin(lat),
    z: cosLat * Math.sin(lon),
  };
}

/** Relative-to-Eye (RTE) floating origin transform: subtract in float64 before GPU float32 upload. */
export function toRteOffset(worldPos64: Vec3d, cameraPos64: Vec3d): Vec3d {
  return {
    x: worldPos64.x - cameraPos64.x,
    y: worldPos64.y - cameraPos64.y,
    z: worldPos64.z - cameraPos64.z,
  };
}

export function floorDiv(a: number, b: number): number {
  return Math.floor(a / b);
}
