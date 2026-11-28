import { sampleEarthPlanet } from './earthTerrain';
import {
  type PlanetConfig,
  type Vec3d,
  clamp,
  cross3,
  dot3,
  faceUVToUnitSphere,
  normalized3,
  scale3,
  sub3,
} from './planetMath';
import {
  BlockId,
  type SparseVoxelWorld,
  VOXEL_CHUNK_DIM,
  type VoxelChunkKey,
} from './voxelWorld';

export interface ChunkGeometryData {
  chunkOrigin64: Vec3d;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  /** RGB colors in [0..255] sRGB format (converted to linear on GPU upload) */
  colors: Uint8Array;
  indices: Uint16Array;
  quadCount: number;
}

function blockAlbedo(id: BlockId): readonly [number, number, number] {
  switch (id) {
    case BlockId.Grass:
      return [98, 148, 66];
    case BlockId.Dirt:
      return [122, 92, 62];
    case BlockId.Stone:
      return [128, 130, 134];
    case BlockId.Sand:
      return [216, 198, 146];
    case BlockId.Snow:
      return [240, 246, 252];
    case BlockId.CastleStone:
      return [168, 164, 156];
    case BlockId.CastleWood:
      return [142, 98, 56];
    case BlockId.IronBattlement:
      return [84, 94, 108];
    case BlockId.TorchBrazier:
      return [255, 178, 72];
    default:
      return [200, 200, 200];
  }
}

function isOpaque(id: BlockId): boolean {
  return id !== BlockId.Air && id !== BlockId.Water;
}

function shadeFace(base: readonly [number, number, number], axis: number, positive: boolean): [number, number, number] {
  let mul = 1.0;
  if (axis === 2) {
    mul = positive ? 1.0 : 0.62;
  } else if (axis === 0) {
    mul = positive ? 0.90 : 0.78;
  } else {
    mul = positive ? 0.94 : 0.74;
  }
  return [
    Math.min(255, Math.round(base[0] * mul)),
    Math.min(255, Math.round(base[1] * mul)),
    Math.min(255, Math.round(base[2] * mul)),
  ];
}

/**
 * Greedy-meshes a 16x16x16 voxel chunk anchored in the planet's local orthonormal tangent frame.
 * Only renders player/castle delta voxels (+ terrain voxels when includeProceduralTerrain = true)
 * so sparse castle structures blend cleanly onto the continuous curved Quadtree surface.
 */
export function buildGreedyVoxelChunkRTE(
  key: VoxelChunkKey,
  world: SparseVoxelWorld,
  includeProceduralTerrain = false,
): ChunkGeometryData {
  const dim = VOXEL_CHUNK_DIM;
  const pad = dim + 2;
  const cfg = world.cfg;
  const voxM = cfg.voxelSizeMeters;
  const halfFace = world.halfFaceVoxels;

  const baseVx = key.cx * dim;
  const baseVy = key.cy * dim;
  const baseVz = key.cz * dim;

  // 1. Exact float64 chunk center & local orthonormal tangent frame (tU x tV == up)
  const centerU = clamp((baseVx + 0.5 * dim) / halfFace, -1, 1);
  const centerV = clamp((baseVy + 0.5 * dim) / halfFace, -1, 1);
  const up = faceUVToUnitSphere(key.faceId, centerU, centerV);

  const epsU = 1e-6;
  const probeU = centerU + epsU <= 1 ? centerU + epsU : centerU - epsU;
  const signU = probeU > centerU ? 1 : -1;
  const duVec = scale3(sub3(faceUVToUnitSphere(key.faceId, probeU, centerV), up), signU);
  const tU = normalized3(sub3(duVec, scale3(up, dot3(duVec, up))));
  const tV = normalized3(cross3(up, tU));

  const centerR = cfg.radiusMeters + (baseVz + 0.5 * dim) * voxM;
  const chunkOrigin64 = scale3(up, centerR);

  // 2. Cache 18x18x18 padded block volume once
  const vol = new Uint8Array(pad * pad * pad);
  const volIdx = (x: number, y: number, z: number) => (x + 1) + (y + 1) * pad + (z + 1) * pad * pad;

  let hasSolid = false;
  for (let z = -1; z <= dim; z++) {
    for (let y = -1; y <= dim; y++) {
      for (let x = -1; x <= dim; x++) {
        const vc = { faceId: key.faceId, vx: baseVx + x, vy: baseVy + y, vz: baseVz + z };
        const block = includeProceduralTerrain ? world.getVoxel(vc) : (world.getDeltaVoxel(vc) ?? BlockId.Air);
        vol[volIdx(x, y, z)] = block;
        if (x >= 0 && x < dim && y >= 0 && y < dim && z >= 0 && z < dim && isOpaque(block)) {
          hasSolid = true;
        }
      }
    }
  }

  if (!hasSolid) {
    return {
      chunkOrigin64,
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      uvs: new Float32Array(0),
      colors: new Uint8Array(0),
      indices: new Uint16Array(0),
      quadCount: 0,
    };
  }

  const basis: readonly Vec3d[] = [tU, tV, up];
  const localToRte = (p0: number, p1: number, p2: number): [number, number, number] => {
    const dx = (p0 - 0.5 * dim) * voxM;
    const dy = (p1 - 0.5 * dim) * voxM;
    const dz = (p2 - 0.5 * dim) * voxM;
    return [
      tU.x * dx + tV.x * dy + up.x * dz,
      tU.y * dx + tV.y * dy + up.y * dz,
      tU.z * dx + tV.z * dy + up.z * dz,
    ];
  };

  const posOut: number[] = [];
  const nrmOut: number[] = [];
  const uvOut: number[] = [];
  const colOut: number[] = [];
  const idxOut: number[] = [];
  let quadCount = 0;

  const mask = new Int16Array(dim * dim);
  const c = [0, 0, 0];
  const q = [0, 0, 0];

  for (let d = 0; d < 3; d++) {
    const uAx = (d + 1) % 3;
    const vAx = (d + 2) % 3;
    q[0] = 0;
    q[1] = 0;
    q[2] = 0;
    q[d] = 1;

    for (let slice = -1; slice < dim; slice++) {
      let n = 0;
      for (let j = 0; j < dim; j++) {
        for (let i = 0; i < dim; i++) {
          c[d] = slice;
          c[uAx] = i;
          c[vAx] = j;

          const a = vol[volIdx(c[0], c[1], c[2])] as BlockId;
          const b = vol[volIdx(c[0] + q[0], c[1] + q[1], c[2] + q[2])] as BlockId;
          const aIn = slice >= 0;
          const bIn = slice + 1 < dim;
          const sa = isOpaque(a);
          const sb = isOpaque(b);

          if (sa && !sb && aIn) {
            mask[n] = a;
          } else if (!sa && sb && bIn) {
            mask[n] = -b;
          } else {
            mask[n] = 0;
          }
          n++;
        }
      }

      for (let j = 0; j < dim; j++) {
        for (let i = 0; i < dim; ) {
          const val = mask[j * dim + i];
          if (val === 0) {
            i++;
            continue;
          }

          let w = 1;
          while (i + w < dim && mask[j * dim + i + w] === val) {
            w++;
          }

          let h = 1;
          outer: while (j + h < dim) {
            for (let k = 0; k < w; k++) {
              if (mask[(j + h) * dim + i + k] !== val) {
                break outer;
              }
            }
            h++;
          }

          for (let row = 0; row < h; row++) {
            for (let col = 0; col < w; col++) {
              mask[(j + row) * dim + i + col] = 0;
            }
          }

          const positive = val > 0;
          const blockId = (positive ? val : -val) as BlockId;
          const bVec = basis[d];
          const nx = positive ? bVec.x : -bVec.x;
          const ny = positive ? bVec.y : -bVec.y;
          const nz = positive ? bVec.z : -bVec.z;
          const rgb = shadeFace(blockAlbedo(blockId), d, positive);

          const p0 = [0, 0, 0];
          const p1 = [0, 0, 0];
          const p2 = [0, 0, 0];
          const p3 = [0, 0, 0];
          p0[d] = p1[d] = p2[d] = p3[d] = slice + 1;
          p0[uAx] = i;     p0[vAx] = j;
          p1[uAx] = i + w; p1[vAx] = j;
          p2[uAx] = i + w; p2[vAx] = j + h;
          p3[uAx] = i;     p3[vAx] = j + h;

          const baseVertex = posOut.length / 3;
          const corners = [
            localToRte(p0[0], p0[1], p0[2]),
            localToRte(p1[0], p1[1], p1[2]),
            localToRte(p2[0], p2[1], p2[2]),
            localToRte(p3[0], p3[1], p3[2]),
          ];
          const cornerUvs: readonly [number, number][] = [
            [0, 0],
            [w * 0.5, 0],
            [w * 0.5, h * 0.5],
            [0, h * 0.5],
          ];
          for (let ci = 0; ci < 4; ci++) {
            const pt = corners[ci];
            posOut.push(pt[0], pt[1], pt[2]);
            nrmOut.push(nx, ny, nz);
            uvOut.push(cornerUvs[ci][0], cornerUvs[ci][1]);
            colOut.push(rgb[0], rgb[1], rgb[2]);
          }

          if (positive) {
            idxOut.push(
              baseVertex, baseVertex + 1, baseVertex + 2,
              baseVertex, baseVertex + 2, baseVertex + 3,
            );
          } else {
            idxOut.push(
              baseVertex, baseVertex + 2, baseVertex + 1,
              baseVertex, baseVertex + 3, baseVertex + 2,
            );
          }
          quadCount++;
          i += w;
        }
      }
    }
  }

  return {
    chunkOrigin64,
    positions: new Float32Array(posOut),
    normals: new Float32Array(nrmOut),
    uvs: new Float32Array(uvOut),
    colors: new Uint8Array(colOut),
    indices: new Uint16Array(idxOut),
    quadCount,
  };
}

/**
 * Generates a double-precision Quadtree Cube-Sphere terrain patch with outward-facing
 * CCW crack-hiding skirts on all 4 borders, outputting RTE float32 vertex buffers.
 */
export function buildPlanetChunkWithSkirtsRTE(
  faceId: number,
  uMin: number,
  vMin: number,
  size: number,
  cfg: PlanetConfig,
  gridSize = 20,
  includeMicro = true,
  visualElevationExaggeration = 1.0,
): ChunkGeometryData {
  const stride = gridSize + 1;
  const surfaceVerts = stride * stride;
  const skirtVerts = stride * 4;
  const totalVerts = surfaceVerts + skirtVerts;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = new Uint8Array(totalVerts * 3);

  const patchArcM = Math.PI * 0.5 * cfg.radiusMeters * (size * 0.5);
  const skirtDepthM = clamp(patchArcM * 0.045, 3.0, 48_000.0);

  const centerDir = faceUVToUnitSphere(faceId, uMin + 0.5 * size, vMin + 0.5 * size);
  const centerSample = sampleEarthPlanet(centerDir, cfg, includeMicro);
  const centerR = cfg.radiusMeters + centerSample.elevationMeters * visualElevationExaggeration;
  const chunkOrigin64 = scale3(centerDir, centerR);

  const dirsX = new Float64Array(surfaceVerts);
  const dirsY = new Float64Array(surfaceVerts);
  const dirsZ = new Float64Array(surfaceVerts);
  const radii = new Float64Array(surfaceVerts);

  // 1. Main surface grid
  for (let row = 0; row <= gridSize; row++) {
    const v = vMin + (row / gridSize) * size;
    for (let col = 0; col <= gridSize; col++) {
      const u = uMin + (col / gridSize) * size;
      const idx = row * stride + col;
      const dir = faceUVToUnitSphere(faceId, u, v);
      const sample = sampleEarthPlanet(dir, cfg, includeMicro);
      const elev = sample.elevationMeters * visualElevationExaggeration;
      const r = cfg.radiusMeters + elev;

      dirsX[idx] = dir.x;
      dirsY[idx] = dir.y;
      dirsZ[idx] = dir.z;
      radii[idx] = r;

      const ptr = idx * 3;
      positions[ptr] = dir.x * r - chunkOrigin64.x;
      positions[ptr + 1] = dir.y * r - chunkOrigin64.y;
      positions[ptr + 2] = dir.z * r - chunkOrigin64.z;

      normals[ptr] = dir.x;
      normals[ptr + 1] = dir.y;
      normals[ptr + 2] = dir.z;

      uvs[idx * 2] = col / gridSize;
      uvs[idx * 2 + 1] = row / gridSize;

      colors[ptr] = sample.color[0];
      colors[ptr + 1] = sample.color[1];
      colors[ptr + 2] = sample.color[2];
    }
  }

  // Compute smooth terrain vertex normals for crisp sunlight relief on hills & ridges
  for (let row = 0; row <= gridSize; row++) {
    for (let col = 0; col <= gridSize; col++) {
      const iL = row * stride + Math.max(0, col - 1);
      const iR = row * stride + Math.min(gridSize, col + 1);
      const iD = Math.max(0, row - 1) * stride + col;
      const iU = Math.min(gridSize, row + 1) * stride + col;

      const ux = positions[iR * 3] - positions[iL * 3];
      const uy = positions[iR * 3 + 1] - positions[iL * 3 + 1];
      const uz = positions[iR * 3 + 2] - positions[iL * 3 + 2];

      const vx = positions[iU * 3] - positions[iD * 3];
      const vy = positions[iU * 3 + 1] - positions[iD * 3 + 1];
      const vz = positions[iU * 3 + 2] - positions[iD * 3 + 2];

      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-8) {
        const ptr = (row * stride + col) * 3;
        normals[ptr] = nx / len;
        normals[ptr + 1] = ny / len;
        normals[ptr + 2] = nz / len;
      }
    }
  }

  const totalQuads = gridSize * gridSize + gridSize * 4;
  const indices = new Uint16Array(totalQuads * 6);
  let iPtr = 0;

  for (let row = 0; row < gridSize; row++) {
    for (let col = 0; col < gridSize; col++) {
      const a = row * stride + col;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices[iPtr++] = a;
      indices[iPtr++] = b;
      indices[iPtr++] = d;
      indices[iPtr++] = a;
      indices[iPtr++] = d;
      indices[iPtr++] = c;
    }
  }

  let nextSkirtVert = surfaceVerts;
  const emitSkirt = (edgeIndex: (k: number) => number, flipWinding: boolean) => {
    const skirtBase = nextSkirtVert;
    for (let k = 0; k <= gridSize; k++) {
      const topIdx = edgeIndex(k);
      const rSkirt = radii[topIdx] - skirtDepthM;
      const ptr = nextSkirtVert * 3;
      positions[ptr] = dirsX[topIdx] * rSkirt - chunkOrigin64.x;
      positions[ptr + 1] = dirsY[topIdx] * rSkirt - chunkOrigin64.y;
      positions[ptr + 2] = dirsZ[topIdx] * rSkirt - chunkOrigin64.z;

      const topPtr = topIdx * 3;
      normals[ptr] = normals[topPtr];
      normals[ptr + 1] = normals[topPtr + 1];
      normals[ptr + 2] = normals[topPtr + 2];

      colors[ptr] = colors[topPtr];
      colors[ptr + 1] = colors[topPtr + 1];
      colors[ptr + 2] = colors[topPtr + 2];
      nextSkirtVert++;
    }
    for (let k = 0; k < gridSize; k++) {
      const t0 = edgeIndex(k);
      const t1 = edgeIndex(k + 1);
      const s0 = skirtBase + k;
      const s1 = skirtBase + k + 1;
      if (!flipWinding) {
        indices[iPtr++] = t0;
        indices[iPtr++] = s0;
        indices[iPtr++] = s1;
        indices[iPtr++] = t0;
        indices[iPtr++] = s1;
        indices[iPtr++] = t1;
      } else {
        indices[iPtr++] = t0;
        indices[iPtr++] = t1;
        indices[iPtr++] = s1;
        indices[iPtr++] = t0;
        indices[iPtr++] = s1;
        indices[iPtr++] = s0;
      }
    }
  };

  emitSkirt((col) => col, false);
  emitSkirt((col) => gridSize * stride + col, true);
  emitSkirt((row) => row * stride, true);
  emitSkirt((row) => row * stride + gridSize, false);

  return {
    chunkOrigin64,
    positions,
    normals,
    uvs,
    colors,
    indices,
    quadCount: totalQuads,
  };
}
