import {
  type PlanetConfig,
  type Vec3d,
  add3,
  clamp,
  cross3,
  normalized3,
  scale3,
  sub3,
} from './planetMath';

export enum Biome {
  DeepOcean = 0,
  ShallowOcean = 1,
  Beach = 2,
  PolarIce = 3,
  Tundra = 4,
  Taiga = 5,
  Grassland = 6,
  TemperateForest = 7,
  Savanna = 8,
  Desert = 9,
  TropicalRainforest = 10,
  AlpineRock = 11,
  SnowPeaks = 12,
}

export const BIOME_NAMES: Record<Biome, string> = {
  [Biome.DeepOcean]: 'Deep Ocean',
  [Biome.ShallowOcean]: 'Coastal Shelf',
  [Biome.Beach]: 'Golden Shore',
  [Biome.PolarIce]: 'Polar Ice Sheet',
  [Biome.Tundra]: 'Arctic Tundra',
  [Biome.Taiga]: 'Boreal Taiga',
  [Biome.Grassland]: 'Emerald Plains',
  [Biome.TemperateForest]: 'Temperate Forest',
  [Biome.Savanna]: 'Highland Savanna',
  [Biome.Desert]: 'Arid Dunes',
  [Biome.TropicalRainforest]: 'Equatorial Jungle',
  [Biome.AlpineRock]: 'Alpine Crags',
  [Biome.SnowPeaks]: 'Glacial Peaks',
};

export const BIOME_COLORS: Record<Biome, readonly [number, number, number]> = {
  [Biome.DeepOcean]: [12, 42, 92],
  [Biome.ShallowOcean]: [26, 108, 158],
  [Biome.Beach]: [216, 198, 148],
  [Biome.PolarIce]: [232, 242, 250],
  [Biome.Tundra]: [148, 160, 142],
  [Biome.Taiga]: [54, 88, 64],
  [Biome.Grassland]: [106, 152, 68],
  [Biome.TemperateForest]: [52, 108, 54],
  [Biome.Savanna]: [172, 156, 82],
  [Biome.Desert]: [214, 182, 122],
  [Biome.TropicalRainforest]: [30, 92, 42],
  [Biome.AlpineRock]: [116, 114, 110],
  [Biome.SnowPeaks]: [242, 246, 252],
};

export interface PlanetSample {
  /** Meters relative to sea level (0 = ocean surface). */
  elevationMeters: number;
  temperatureC: number;
  moisture: number;
  biome: Biome;
  color: readonly [number, number, number];
}

const GRAD3: readonly [number, number, number][] = [
  [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0],
  [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1],
  [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1],
];

function hash3(ix: number, iy: number, iz: number, seed: number): number {
  let h =
    Math.imul(ix | 0, 374761393) ^
    Math.imul(iy | 0, 668265263) ^
    Math.imul(iz | 0, 2147483647) ^
    Math.imul(seed | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function gradDot(
  ix: number,
  iy: number,
  iz: number,
  fx: number,
  fy: number,
  fz: number,
  seed: number,
): number {
  const g = GRAD3[hash3(ix, iy, iz, seed) % 12];
  return g[0] * fx + g[1] * fy + g[2] * fz;
}

export function noise3D(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const u = fade(fx);
  const v = fade(fy);
  const w = fade(fz);

  const n000 = gradDot(ix, iy, iz, fx, fy, fz, seed);
  const n100 = gradDot(ix + 1, iy, iz, fx - 1, fy, fz, seed);
  const n010 = gradDot(ix, iy + 1, iz, fx, fy - 1, fz, seed);
  const n110 = gradDot(ix + 1, iy + 1, iz, fx - 1, fy - 1, fz, seed);
  const n001 = gradDot(ix, iy, iz + 1, fx, fy, fz - 1, seed);
  const n101 = gradDot(ix + 1, iy, iz + 1, fx - 1, fy, fz - 1, seed);
  const n011 = gradDot(ix, iy + 1, iz + 1, fx, fy - 1, fz - 1, seed);
  const n111 = gradDot(ix + 1, iy + 1, iz + 1, fx - 1, fy - 1, fz - 1, seed);

  const nx00 = lerp(n000, n100, u);
  const nx10 = lerp(n010, n110, u);
  const nx01 = lerp(n001, n101, u);
  const nx11 = lerp(n011, n111, u);
  return lerp(lerp(nx00, nx10, v), lerp(nx01, nx11, v), w);
}

export function fbm3D(x: number, y: number, z: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise3D(x * freq, y * freq, z * freq, seed + i * 101) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

export function ridged3D(x: number, y: number, z: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let weight = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    let sig = 1 - Math.abs(noise3D(x * freq, y * freq, z * freq, seed + i * 131));
    sig = sig * sig * weight;
    weight = clamp(sig * 2, 0, 1);
    sum += sig * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.1;
  }
  return sum / norm;
}

/**
 * Deterministic Earth-like planet sampler operating on the unit sphere direction.
 * Combines macro continents, meso tectonic ridges, and walkable human-scale micro hills.
 */
export function sampleEarthPlanet(
  unitDir: Vec3d,
  cfg: PlanetConfig,
  includeWalkableMicro = true,
): PlanetSample {
  const seed = cfg.worldSeed;

  // 1. Macro domain warp for organic coastlines & archipelagos
  const warpScale = 1.6;
  const wx = fbm3D(unitDir.x * warpScale, unitDir.y * warpScale, unitDir.z * warpScale, 3, seed + 11) * 0.35;
  const wy = fbm3D(unitDir.x * warpScale + 5.2, unitDir.y * warpScale + 1.3, unitDir.z * warpScale, 3, seed + 23) * 0.35;
  const wz = fbm3D(unitDir.x * warpScale, unitDir.y * warpScale + 2.8, unitDir.z * warpScale + 7.1, 3, seed + 37) * 0.35;

  const px = unitDir.x + wx;
  const py = unitDir.y + wy;
  const pz = unitDir.z + wz;

  // 2. Macro continents (~65% ocean / 35% land) + tectonic mountain ranges
  const continent = fbm3D(px * 2.2, py * 2.2, pz * 2.2, 5, seed) - 0.04;
  const landMask = clamp(continent * 6.0, 0, 1);
  const mountainMask = clamp((continent - 0.04) * 3.5, 0, 1);
  const ridges = ridged3D(px * 7.5, py * 7.5, pz * 7.5, 4, seed + 700);

  let elevationMeters: number;
  if (continent < 0) {
    elevationMeters = continent * 11_000;
  } else {
    const baseLand = Math.pow(continent, 1.15) * 2_400;
    const mountains = Math.pow(ridges, 2.2) * 6_500 * mountainMask;
    elevationMeters = baseLand + mountains;
  }

  // 3. Walkable human-scale relief (320 m rolling hills + 38 m rocky ridges)
  if (includeWalkableMicro && landMask > 0.01) {
    const fHills = cfg.radiusMeters / 320.0;
    const fRocks = cfg.radiusMeters / 38.0;

    const hills = fbm3D(unitDir.x * fHills, unitDir.y * fHills, unitDir.z * fHills, 3, seed + 2100);
    const rocks = ridged3D(unitDir.x * fRocks, unitDir.y * fRocks, unitDir.z * fRocks, 2, seed + 2500);

    const coastalDamp = clamp((elevationMeters - 6.0) / 40.0, 0.05, 1.0);
    const ruggedness = 1.0 + 1.6 * mountainMask;
    elevationMeters += (hills * 20.0 + (rocks - 0.35) * 11.0) * coastalDamp * ruggedness * landMask;
  }

  // 4. Climate: latitude + altitude lapse rate (-6.5 C/km) + Hadley moisture bands
  const absLat = Math.abs(Math.asin(clamp(unitDir.y, -1, 1))) / (0.5 * Math.PI);
  const seaLevelTemp = 32 * Math.cos(absLat * Math.PI * 0.52) - 4;
  const tempNoise = fbm3D(unitDir.x * 3.5, unitDir.y * 3.5, unitDir.z * 3.5, 2, seed + 1200) * 6;
  const temperatureC = seaLevelTemp + tempNoise - Math.max(0, elevationMeters) * 0.0065;

  const latMoisture = 0.52 + 0.22 * Math.cos(absLat * Math.PI * 3.0);
  const moistNoise = fbm3D(unitDir.x * 4.0, unitDir.y * 4.0, unitDir.z * 4.0, 3, seed + 1600) * 0.45;
  const moisture = clamp(latMoisture + moistNoise, 0, 1);

  // 5. Whittaker Biome classification
  let biome: Biome;
  if (elevationMeters < -250) {
    biome = temperatureC < -12 ? Biome.PolarIce : Biome.DeepOcean;
  } else if (elevationMeters < 0) {
    biome = temperatureC < -10 ? Biome.PolarIce : Biome.ShallowOcean;
  } else if (elevationMeters < 18 && temperatureC > 0) {
    biome = Biome.Beach;
  } else if (elevationMeters > 4_200 || (elevationMeters > 2_800 && temperatureC < -2)) {
    biome = Biome.SnowPeaks;
  } else if (elevationMeters > 2_600) {
    biome = Biome.AlpineRock;
  } else if (temperatureC < -8) {
    biome = Biome.PolarIce;
  } else if (temperatureC < 1) {
    biome = Biome.Tundra;
  } else if (temperatureC < 8) {
    biome = moisture > 0.35 ? Biome.Taiga : Biome.Grassland;
  } else if (temperatureC < 21) {
    biome = moisture < 0.25 ? Biome.Desert : moisture < 0.55 ? Biome.Grassland : Biome.TemperateForest;
  } else {
    biome = moisture < 0.28 ? Biome.Desert : moisture < 0.55 ? Biome.Savanna : Biome.TropicalRainforest;
  }

  return {
    elevationMeters,
    temperatureC,
    moisture,
    biome,
    color: BIOME_COLORS[biome],
  };
}

/** True terrain surface normal on the curved sphere via central differences. */
export function sampleSurfaceNormal(
  unitDir: Vec3d,
  cfg: PlanetConfig,
  stepMeters = 1.5,
): Vec3d {
  const up = normalized3(unitDir);
  const ref: Vec3d = Math.abs(up.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const t1 = normalized3(cross3(ref, up));
  const t2 = normalized3(cross3(up, t1));

  const eps = stepMeters / cfg.radiusMeters;
  const hP1 = sampleEarthPlanet(normalized3(add3(up, scale3(t1, eps))), cfg).elevationMeters;
  const hM1 = sampleEarthPlanet(normalized3(sub3(up, scale3(t1, eps))), cfg).elevationMeters;
  const hP2 = sampleEarthPlanet(normalized3(add3(up, scale3(t2, eps))), cfg).elevationMeters;
  const hM2 = sampleEarthPlanet(normalized3(sub3(up, scale3(t2, eps))), cfg).elevationMeters;

  const dhDt1 = (hP1 - hM1) / (2 * stepMeters);
  const dhDt2 = (hP2 - hM2) / (2 * stepMeters);
  return normalized3(sub3(sub3(up, scale3(t1, dhDt1)), scale3(t2, dhDt2)));
}

export interface PlanetLandmark {
  id: string;
  name: string;
  description: string;
  dir: Vec3d;
}

/** Deterministically locates scenic continental landmarks across the 1,000,000 km planet. */
export function findPlanetLandmarks(cfg: PlanetConfig): PlanetLandmark[] {
  const searchBiome = (
    predicate: (s: PlanetSample, dir: Vec3d) => boolean,
    fallback: Vec3d,
    latBand: [number, number] = [-0.6, 0.6],
  ): Vec3d => {
    for (let i = 0; i < 320; i++) {
      const golden = i * 2.399963229728653;
      const y = latBand[0] + ((i % 40) / 39) * (latBand[1] - latBand[0]);
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const dir = normalized3({ x: Math.cos(golden) * r, y, z: Math.sin(golden) * r });
      const sample = sampleEarthPlanet(dir, cfg, false);
      if (predicate(sample, dir)) {
        return dir;
      }
    }
    return normalized3(fallback);
  };

  const citadelDir = searchBiome(
    (s) =>
      (s.biome === Biome.Grassland || s.biome === Biome.TemperateForest) &&
      s.elevationMeters > 120 &&
      s.elevationMeters < 950,
    { x: 0.42, y: 0.42, z: 0.80 },
    [0.2, 0.55],
  );

  const alpineDir = searchBiome(
    (s) => (s.biome === Biome.AlpineRock || s.biome === Biome.SnowPeaks) && s.elevationMeters > 2_700,
    { x: -0.65, y: 0.48, z: 0.58 },
    [0.15, 0.72],
  );

  const coastDir = searchBiome(
    (s) =>
      (s.biome === Biome.Beach || s.biome === Biome.TropicalRainforest || s.biome === Biome.Savanna) &&
      s.elevationMeters > 8 &&
      s.elevationMeters < 180,
    { x: 0.85, y: 0.12, z: -0.51 },
    [-0.25, 0.25],
  );

  const northPoleDir = normalized3({ x: 0.0, y: 1.0, z: 1.4e-7 });

  return [
    {
      id: 'citadel',
      name: 'Crown Citadel',
      description: 'Temperate highland bastion overlooking emerald valleys',
      dir: citadelDir,
    },
    {
      id: 'alpine',
      name: 'Glacial Ridge',
      description: 'High-altitude tectonic mountain spine above 2,700 m',
      dir: alpineDir,
    },
    {
      id: 'coast',
      name: 'Equatorial Bay',
      description: 'Warm sunlit tropical coastline and turquoise shallows',
      dir: coastDir,
    },
    {
      id: 'north-pole',
      name: 'North Pole',
      description: 'Polar ice cap at 90° N — pole-safe parallel transport test',
      dir: northPoleDir,
    },
  ];
}
