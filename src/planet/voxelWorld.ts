import { Biome, sampleEarthPlanet } from './earthTerrain';
import {
  DEFAULT_PLANET_CONFIG,
  type PlanetConfig,
  type Vec3d,
  clamp,
  faceUVToUnitSphere,
  floorDiv,
  length3,
  normalized3,
  scale3,
  unitSphereToCubeFace,
} from './planetMath';
import { base64ToBytes, bytesToBase64, deserializeChunkDelta, serializeChunkDelta } from './deltaCodec';

export enum BlockId {
  Air = 0,
  Grass = 1,
  Dirt = 2,
  Stone = 3,
  Sand = 4,
  Snow = 5,
  Water = 6,
  CastleStone = 7,
  CastleWood = 8,
  IronBattlement = 9,
  TorchBrazier = 10,
}

export interface BlockPaletteEntry {
  id: BlockId;
  name: string;
  role: string;
  hotkey: string;
  swatchHex: string;
}

export const BUILDABLE_BLOCKS: readonly BlockPaletteEntry[] = [
  { id: BlockId.CastleStone, name: 'Castle Stone', role: 'Fortress Ashlar', hotkey: '1', swatchHex: '#a8a59e' },
  { id: BlockId.CastleWood, name: 'Oak Timber', role: 'Beams & Gate', hotkey: '2', swatchHex: '#8d6138' },
  { id: BlockId.IronBattlement, name: 'Forged Iron', role: 'Siege Crown', hotkey: '3', swatchHex: '#4f5a69' },
  { id: BlockId.TorchBrazier, name: 'Ember Brazier', role: 'Night Beacon', hotkey: '4', swatchHex: '#f09e3c' },
  { id: BlockId.Air, name: 'Excavate', role: 'Carve / Mine', hotkey: '5', swatchHex: '#2a3548' },
];

export const VOXEL_CHUNK_DIM = 16;

export interface VoxelCoord {
  faceId: number;
  vx: number;
  vy: number;
  vz: number;
}

export interface VoxelChunkKey {
  faceId: number;
  cx: number;
  cy: number;
  cz: number;
}

export function chunkKeyToString(k: VoxelChunkKey): string {
  return `${k.faceId}:${k.cx}:${k.cy}:${k.cz}`;
}

export function parseChunkKey(str: string): VoxelChunkKey | null {
  const parts = str.split(':');
  if (parts.length !== 4) return null;
  const faceId = Number(parts[0]);
  const cx = Number(parts[1]);
  const cy = Number(parts[2]);
  const cz = Number(parts[3]);
  if (!Number.isInteger(faceId) || !Number.isInteger(cx) || !Number.isInteger(cy) || !Number.isInteger(cz)) {
    return null;
  }
  return { faceId, cx, cy, cz };
}

export interface PersistedWorldDeltaPayload {
  worldSeed: number;
  chunks: Record<string, string>; // chunkKeyStr -> base64 VRVD payload
}

/**
 * Zero-storage wilderness + sparse player/castle delta voxel overlay.
 * Base terrain is deterministically sampled from Earth terrain; only castle blocks & trenches
 * occupy memory or persistence storage.
 */
export class SparseVoxelWorld {
  readonly cfg: PlanetConfig;
  readonly halfFaceVoxels: number;
  private readonly deltas = new Map<string, Map<number, BlockId>>();
  private readonly dirtyChunks = new Set<string>();
  private totalEditCount = 0;

  constructor(cfg: PlanetConfig = DEFAULT_PLANET_CONFIG) {
    this.cfg = cfg;
    this.halfFaceVoxels = Math.round((cfg.radiusMeters * Math.PI * 0.25) / cfg.voxelSizeMeters);
  }

  worldPosToVoxel(worldPos64: Vec3d): VoxelCoord {
    const r = length3(worldPos64);
    const dir = r > 1e-12 ? scale3(worldPos64, 1 / r) : { x: 0, y: 1, z: 0 };
    const fuv = unitSphereToCubeFace(dir);
    return {
      faceId: fuv.faceId,
      vx: Math.floor(fuv.u * this.halfFaceVoxels),
      vy: Math.floor(fuv.v * this.halfFaceVoxels),
      vz: Math.floor((r - this.cfg.radiusMeters) / this.cfg.voxelSizeMeters),
    };
  }

  voxelToWorldPos(vc: VoxelCoord): Vec3d {
    const u = clamp((vc.vx + 0.5) / this.halfFaceVoxels, -1, 1);
    const v = clamp((vc.vy + 0.5) / this.halfFaceVoxels, -1, 1);
    const dir = faceUVToUnitSphere(vc.faceId, u, v);
    const r = this.cfg.radiusMeters + (vc.vz + 0.5) * this.cfg.voxelSizeMeters;
    return scale3(dir, r);
  }

  splitChunkIndex(vc: VoxelCoord): { key: VoxelChunkKey; keyStr: string; localIdx: number } {
    const cx = floorDiv(vc.vx, VOXEL_CHUNK_DIM);
    const cy = floorDiv(vc.vy, VOXEL_CHUNK_DIM);
    const cz = floorDiv(vc.vz, VOXEL_CHUNK_DIM);
    const lx = vc.vx - cx * VOXEL_CHUNK_DIM;
    const ly = vc.vy - cy * VOXEL_CHUNK_DIM;
    const lz = vc.vz - cz * VOXEL_CHUNK_DIM;
    const localIdx = lx + ly * VOXEL_CHUNK_DIM + lz * VOXEL_CHUNK_DIM * VOXEL_CHUNK_DIM;
    const key: VoxelChunkKey = { faceId: vc.faceId, cx, cy, cz };
    return { key, keyStr: chunkKeyToString(key), localIdx };
  }

  setVoxel(vc: VoxelCoord, block: BlockId): VoxelChunkKey {
    const { key, keyStr, localIdx } = this.splitChunkIndex(vc);
    let chunkMap = this.deltas.get(keyStr);
    if (!chunkMap) {
      chunkMap = new Map<number, BlockId>();
      this.deltas.set(keyStr, chunkMap);
    }
    const existed = chunkMap.has(localIdx);
    chunkMap.set(localIdx, block);
    if (!existed) {
      this.totalEditCount += 1;
    }
    this.dirtyChunks.add(keyStr);

    // Mark neighbor chunks dirty when editing on a 16-voxel border so greedy face culling stays watertight
    const lx = vc.vx - key.cx * VOXEL_CHUNK_DIM;
    const ly = vc.vy - key.cy * VOXEL_CHUNK_DIM;
    const lz = vc.vz - key.cz * VOXEL_CHUNK_DIM;
    if (lx === 0) this.dirtyChunks.add(chunkKeyToString({ ...key, cx: key.cx - 1 }));
    if (lx === VOXEL_CHUNK_DIM - 1) this.dirtyChunks.add(chunkKeyToString({ ...key, cx: key.cx + 1 }));
    if (ly === 0) this.dirtyChunks.add(chunkKeyToString({ ...key, cy: key.cy - 1 }));
    if (ly === VOXEL_CHUNK_DIM - 1) this.dirtyChunks.add(chunkKeyToString({ ...key, cy: key.cy + 1 }));
    if (lz === 0) this.dirtyChunks.add(chunkKeyToString({ ...key, cz: key.cz - 1 }));
    if (lz === VOXEL_CHUNK_DIM - 1) this.dirtyChunks.add(chunkKeyToString({ ...key, cz: key.cz + 1 }));
    return key;
  }

  getDeltaVoxel(vc: VoxelCoord): BlockId | undefined {
    const { keyStr, localIdx } = this.splitChunkIndex(vc);
    return this.deltas.get(keyStr)?.get(localIdx);
  }

  getProceduralVoxel(vc: VoxelCoord): BlockId {
    const u = clamp((vc.vx + 0.5) / this.halfFaceVoxels, -1, 1);
    const v = clamp((vc.vy + 0.5) / this.halfFaceVoxels, -1, 1);
    const dir = faceUVToUnitSphere(vc.faceId, u, v);
    const sample = sampleEarthPlanet(dir, this.cfg, true);
    const groundVz = Math.floor(sample.elevationMeters / this.cfg.voxelSizeMeters);

    if (vc.vz > groundVz) {
      return vc.vz <= 0 ? BlockId.Water : BlockId.Air;
    }
    if (vc.vz < groundVz - 3) {
      return BlockId.Stone;
    }
    switch (sample.biome) {
      case Biome.Beach:
      case Biome.Desert:
        return BlockId.Sand;
      case Biome.PolarIce:
      case Biome.SnowPeaks:
        return BlockId.Snow;
      case Biome.AlpineRock:
        return BlockId.Stone;
      default:
        return vc.vz === groundVz ? BlockId.Grass : BlockId.Dirt;
    }
  }

  getVoxel(vc: VoxelCoord): BlockId {
    const override = this.getDeltaVoxel(vc);
    if (override !== undefined) return override;
    return this.getProceduralVoxel(vc);
  }

  isSolid(vc: VoxelCoord): boolean {
    const b = this.getVoxel(vc);
    return b !== BlockId.Air && b !== BlockId.Water;
  }

  /**
   * Scans sparse delta blocks first (fast O(1) lookup) over procedural Earth elevation
   * so players walk seamlessly onto castle battlements, keeps, and bridges.
   */
  sampleWalkableFloorAltitude(worldPos64: Vec3d, maxStepUpMeters = 1.6): number {
    const dir = normalized3(worldPos64);
    let floorAlt = sampleEarthPlanet(dir, this.cfg, true).elevationMeters;

    const vc = this.worldPosToVoxel(worldPos64);
    const topZ = vc.vz + Math.ceil(maxStepUpMeters / this.cfg.voxelSizeMeters);
    const botZ = vc.vz - 4;
    for (let z = topZ; z >= botZ; z--) {
      const override = this.getDeltaVoxel({ faceId: vc.faceId, vx: vc.vx, vy: vc.vy, vz: z });
      if (override !== undefined && override !== BlockId.Air && override !== BlockId.Water) {
        const voxelTop = (z + 1) * this.cfg.voxelSizeMeters;
        if (voxelTop > floorAlt) {
          floorAlt = voxelTop;
        }
        break;
      }
    }
    return floorAlt;
  }

  /**
   * Stamps a medieval crenellated stone Citadel Keep with 4 corner turrets,
   * gatehouse arch, courtyard floor, timber beams, and glowing ember braziers.
   */
  stampCitadel(anchorWorldPos64: Vec3d): VoxelCoord {
    const base = this.worldPosToVoxel(anchorWorldPos64);
    const half = 6; // 13x13 footprint

    // Foundation plinth (extends 3 voxels deep into slope so nothing ever floats!)
    for (let dx = -half; dx <= half; dx++) {
      for (let dy = -half; dy <= half; dy++) {
        for (let dz = -3; dz <= 0; dz++) {
          this.setVoxel(
            { faceId: base.faceId, vx: base.vx + dx, vy: base.vy + dy, vz: base.vz + dz },
            BlockId.CastleStone,
          );
        }
      }
    }

    // Perimeter curtain walls (height 6) with arched front gatehouse
    for (let z = 1; z <= 6; z++) {
      for (let dx = -half; dx <= half; dx++) {
        for (let dy = -half; dy <= half; dy++) {
          const isEdge = Math.abs(dx) === half || Math.abs(dy) === half;
          if (!isEdge) continue;

          // Gatehouse doorway on -dy and +dy sides (3 voxels wide, 4 voxels tall)
          const isGate = (dy === -half || dy === half) && Math.abs(dx) <= 1 && z <= 4;
          if (isGate) continue;

          // Battlement merlons along the top parapet
          if (z === 6 && (dx + dy) % 2 !== 0) continue;

          const block = z === 5 ? BlockId.IronBattlement : BlockId.CastleStone;
          this.setVoxel(
            { faceId: base.faceId, vx: base.vx + dx, vy: base.vy + dy, vz: base.vz + z },
            block,
          );
        }
      }
    }

    // Timber walkway & gate lintel
    for (let dx = -2; dx <= 2; dx++) {
      this.setVoxel(
        { faceId: base.faceId, vx: base.vx + dx, vy: base.vy - half, vz: base.vz + 5 },
        BlockId.CastleWood,
      );
      this.setVoxel(
        { faceId: base.faceId, vx: base.vx + dx, vy: base.vy + half, vz: base.vz + 5 },
        BlockId.CastleWood,
      );
    }

    // Four 3x3 tall corner towers (height 11) with ember braziers on top
    const corners: readonly [number, number][] = [
      [-half, -half],
      [half, -half],
      [-half, half],
      [half, half],
    ];
    for (const [cx, cy] of corners) {
      for (let z = 1; z <= 10; z++) {
        for (let tx = -1; tx <= 1; tx++) {
          for (let ty = -1; ty <= 1; ty++) {
            const shell = Math.abs(tx) === 1 || Math.abs(ty) === 1 || z === 9;
            if (!shell) continue;
            if (z === 10 && Math.abs(tx) === 1 && Math.abs(ty) === 1) {
              this.setVoxel(
                { faceId: base.faceId, vx: base.vx + cx + tx, vy: base.vy + cy + ty, vz: base.vz + z },
                BlockId.IronBattlement,
              );
            } else if (z < 10) {
              this.setVoxel(
                { faceId: base.faceId, vx: base.vx + cx + tx, vy: base.vy + cy + ty, vz: base.vz + z },
                BlockId.CastleStone,
              );
            }
          }
        }
      }
      // Brazier fire crown at center of each tower
      this.setVoxel(
        { faceId: base.faceId, vx: base.vx + cx, vy: base.vy + cy, vz: base.vz + 10 },
        BlockId.TorchBrazier,
      );
    }

    // Central high Keep spire (5x5, height 14)
    for (let z = 1; z <= 13; z++) {
      for (let kx = -2; kx <= 2; kx++) {
        for (let ky = -2; ky <= 2; ky++) {
          const isWall = Math.abs(kx) === 2 || Math.abs(ky) === 2;
          const isFloor = z === 1 || z === 7 || z === 12;
          if (!isWall && !isFloor) continue;
          const isKeepDoor = ky === -2 && kx === 0 && z >= 2 && z <= 4;
          if (isKeepDoor) continue;
          if (z === 13 && (kx + ky) % 2 !== 0) continue;

          const b =
            z === 12
              ? BlockId.IronBattlement
              : z === 7 && !isWall
                ? BlockId.CastleWood
                : BlockId.CastleStone;
          this.setVoxel(
            { faceId: base.faceId, vx: base.vx + kx, vy: base.vy + ky, vz: base.vz + z },
            b,
          );
        }
      }
    }
    this.setVoxel({ faceId: base.faceId, vx: base.vx, vy: base.vy, vz: base.vz + 13 }, BlockId.TorchBrazier);

    return base;
  }

  /** Stamps a compact 5x5 crenellated Watchtower right in front of the player. */
  stampWatchtower(anchorWorldPos64: Vec3d): VoxelCoord {
    const base = this.worldPosToVoxel(anchorWorldPos64);
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        for (let dz = -2; dz <= 0; dz++) {
          this.setVoxel(
            { faceId: base.faceId, vx: base.vx + dx, vy: base.vy + dy, vz: base.vz + dz },
            BlockId.CastleStone,
          );
        }
      }
    }
    for (let z = 1; z <= 8; z++) {
      for (let dx = -2; dx <= 2; dx++) {
        for (let dy = -2; dy <= 2; dy++) {
          const edge = Math.abs(dx) === 2 || Math.abs(dy) === 2;
          if (!edge && z !== 7) continue;
          if (dy === -2 && dx === 0 && z <= 3) continue;
          if (z === 8 && (dx + dy) % 2 !== 0) continue;
          const b = z === 7 && !edge ? BlockId.CastleWood : z === 8 ? BlockId.IronBattlement : BlockId.CastleStone;
          this.setVoxel(
            { faceId: base.faceId, vx: base.vx + dx, vy: base.vy + dy, vz: base.vz + z },
            b,
          );
        }
      }
    }
    this.setVoxel({ faceId: base.faceId, vx: base.vx, vy: base.vy, vz: base.vz + 8 }, BlockId.TorchBrazier);
    return base;
  }

  getModifiedChunkKeys(): VoxelChunkKey[] {
    const keys: VoxelChunkKey[] = [];
    for (const keyStr of this.deltas.keys()) {
      const parsed = parseChunkKey(keyStr);
      if (parsed) keys.push(parsed);
    }
    return keys;
  }

  consumeDirtyChunks(): VoxelChunkKey[] {
    const out: VoxelChunkKey[] = [];
    for (const keyStr of this.dirtyChunks) {
      const parsed = parseChunkKey(keyStr);
      if (parsed) out.push(parsed);
    }
    this.dirtyChunks.clear();
    return out;
  }

  get modifiedChunkCount(): number {
    return this.deltas.size;
  }

  get modifiedBlockCount(): number {
    return this.totalEditCount;
  }

  exportDeltas(): PersistedWorldDeltaPayload {
    const chunks: Record<string, string> = {};
    for (const [keyStr, editMap] of this.deltas.entries()) {
      if (editMap.size === 0) continue;
      chunks[keyStr] = bytesToBase64(serializeChunkDelta(editMap));
    }
    return { worldSeed: this.cfg.worldSeed, chunks };
  }

  importDeltas(payload: PersistedWorldDeltaPayload): number {
    if (payload.worldSeed !== this.cfg.worldSeed) return 0;
    let restoredBlocks = 0;
    for (const [keyStr, b64] of Object.entries(payload.chunks)) {
      const bytes = base64ToBytes(b64);
      const map = deserializeChunkDelta(bytes);
      if (!map) continue;
      let existing = this.deltas.get(keyStr);
      if (!existing) {
        existing = new Map<number, BlockId>();
        this.deltas.set(keyStr, existing);
      }
      for (const [idx, blockId] of map.entries()) {
        if (!existing.has(idx)) {
          this.totalEditCount += 1;
        }
        existing.set(idx, blockId as BlockId);
        restoredBlocks += 1;
      }
      this.dirtyChunks.add(keyStr);
    }
    return restoredBlocks;
  }

  clearAllEdits(): void {
    for (const keyStr of this.deltas.keys()) {
      this.dirtyChunks.add(keyStr);
    }
    this.deltas.clear();
    this.totalEditCount = 0;
  }
}
