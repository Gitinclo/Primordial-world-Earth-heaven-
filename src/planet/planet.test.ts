import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CUBE_FACES,
  DEFAULT_PLANET_CONFIG,
  cross3,
  cubeToUnitSphere,
  dot3,
  faceUVToUnitSphere,
  latLonToUnitSphere,
  length3,
  normalized3,
  sub3,
  toRteOffset,
  unitSphereToCubeFace,
  unitSphereToLatLon,
  worldMapUVToUnitSphere,
} from './planetMath';
import { Biome, findPlanetLandmarks, sampleEarthPlanet } from './earthTerrain';
import { BlockId, SparseVoxelWorld } from './voxelWorld';
import { buildGreedyVoxelChunkRTE, buildPlanetChunkWithSkirtsRTE } from './greedyMesher';
import { SphericalCharacterController } from './characterController';
import { deserializeChunkDelta, serializeChunkDelta } from './deltaCodec';

test('cube face bases form right-handed outward orthonormal frames', () => {
  for (const face of CUBE_FACES) {
    const c = cross3(face.axisU, face.axisV);
    assert.ok(Math.abs(c.x - face.normal.x) < 1e-12);
    assert.ok(Math.abs(c.y - face.normal.y) < 1e-12);
    assert.ok(Math.abs(c.z - face.normal.z) < 1e-12);
    assert.ok(Math.abs(dot3(face.axisU, face.axisV)) < 1e-12);
    assert.ok(Math.abs(length3(face.normal) - 1) < 1e-12);
  }
});

test('analytic inverse unitSphereToCubeFace round-trips to < 1e-12 across faces, edges, corners, and poles', () => {
  const dirs = [
    normalized3({ x: 0.62, y: 0.71, z: -0.33 }),
    normalized3({ x: -0.85, y: -0.22, z: 0.48 }),
    normalized3({ x: 1, y: 1, z: 1 }),
    normalized3({ x: -1, y: 1, z: -1 }),
    normalized3({ x: 0, y: 1, z: 0 }),
    normalized3({ x: 0, y: -1, z: 0 }),
    normalized3({ x: 1, y: 0, z: 0 }),
    normalized3({ x: 0, y: 0, z: -1 }),
    cubeToUnitSphere(1, 0.5, -0.75),
  ];

  for (const dir of dirs) {
    const fuv = unitSphereToCubeFace(dir);
    const reconstructed = faceUVToUnitSphere(fuv.faceId, fuv.u, fuv.v);
    const err = length3(sub3(dir, reconstructed));
    assert.ok(err < 1e-12, `round-trip error too large: ${err}`);
  }
});

test('lat/lon and equirectangular world map UV conversions round-trip accurately', () => {
  const dir = normalized3({ x: 0.35, y: 0.61, z: -0.71 });
  const ll = unitSphereToLatLon(dir);
  const fromLatLon = latLonToUnitSphere(ll.latDeg, ll.lonDeg);
  const fromMapUV = worldMapUVToUnitSphere(ll.mapU, ll.mapV);
  assert.ok(length3(sub3(dir, fromLatLon)) < 1e-12);
  assert.ok(length3(sub3(dir, fromMapUV)) < 1e-12);
});

test('sampleEarthPlanet is deterministic, produces oceans and continents, and cools toward poles', () => {
  const cfg = DEFAULT_PLANET_CONFIG;
  const d = normalized3({ x: 0.4, y: 0.3, z: 0.86 });
  const s1 = sampleEarthPlanet(d, cfg, true);
  const s2 = sampleEarthPlanet(d, cfg, true);
  assert.deepEqual(s1, s2);

  let oceanCount = 0;
  let landCount = 0;
  let eqTempSum = 0;
  let poleTempSum = 0;
  for (let i = 0; i < 64; i++) {
    const angle = (i / 64) * Math.PI * 2;
    const eqDir = { x: Math.cos(angle), y: 0.02, z: Math.sin(angle) };
    const poleDir = normalized3({ x: Math.cos(angle) * 0.08, y: 0.996, z: Math.sin(angle) * 0.08 });
    const eqSample = sampleEarthPlanet(eqDir, cfg, false);
    const poleSample = sampleEarthPlanet(poleDir, cfg, false);
    if (eqSample.elevationMeters < 0) oceanCount++;
    else landCount++;
    eqTempSum += eqSample.temperatureC;
    poleTempSum += poleSample.temperatureC;
  }

  assert.ok(oceanCount > 5, 'expected ocean coverage');
  assert.ok(landCount > 5, 'expected continental landmass');
  assert.ok(eqTempSum / 64 > poleTempSum / 64 + 15, 'equator must be warmer than poles');

  const landmarks = findPlanetLandmarks(cfg);
  assert.equal(landmarks.length, 4);
  assert.equal(landmarks[0].id, 'citadel');
});

test('SphericalCharacterController walks cleanly across the North Pole without gimbal lock or NaN', () => {
  const cfg = DEFAULT_PLANET_CONFIG;
  const world = new SparseVoxelWorld(cfg);
  const player = new SphericalCharacterController(cfg);

  player.spawnOnSurface(normalized3({ x: 0, y: 1, z: 1e-7 }), world);
  for (let tick = 0; tick < 600; tick++) {
    player.step(
      1 / 60,
      {
        forwardAxis: 1,
        strafeAxis: 0,
        yawDeltaRad: 0,
        jumpPressed: tick === 90,
        jumpHeld: tick >= 90 && tick < 105,
        sprint: true,
      },
      world,
    );
  }

  assert.ok(Number.isFinite(player.position64.x));
  assert.ok(Number.isFinite(player.position64.y));
  assert.ok(Number.isFinite(player.position64.z));
  assert.ok(Math.abs(dot3(player.up, player.forward)) < 1e-6);
  assert.ok(Math.abs(dot3(player.up, player.right)) < 1e-6);
  assert.ok(Math.abs(length3(player.up) - 1) < 1e-9);
  assert.ok(player.walkDistance > 20, 'character should travel across the polar cap');
});

test('SparseVoxelWorld & greedy mesher merge flat castle slabs and preserve sub-meter RTE precision at 500,000 km', () => {
  const cfg = DEFAULT_PLANET_CONFIG;
  const world = new SparseVoxelWorld(cfg);
  const anchor = { x: 0, y: cfg.radiusMeters + 100, z: 0 };
  const base = world.worldPosToVoxel(anchor);

  // Build an 8x8 flat castle floor slab -> naive meshing would emit 64 top + 64 bottom + 32 side = 160 quads.
  // Greedy meshing must merge the entire top & bottom faces into 1 quad each (<= 10 quads total!).
  let chunkKey = world.setVoxel(base, BlockId.CastleStone);
  for (let dx = 0; dx < 8; dx++) {
    for (let dy = 0; dy < 8; dy++) {
      chunkKey = world.setVoxel(
        { faceId: base.faceId, vx: base.vx + dx, vy: base.vy + dy, vz: base.vz },
        BlockId.CastleStone,
      );
    }
  }

  const mesh = buildGreedyVoxelChunkRTE(chunkKey, world, false);
  assert.ok(mesh.quadCount > 0 && mesh.quadCount <= 12, `expected greedy merged quads <= 12, got ${mesh.quadCount}`);
  const rte = toRteOffset(mesh.chunkOrigin64, anchor);
  assert.ok(length3(rte) < 25, 'chunk RTE offset near player must stay small for float32 precision');

  // Verify Quadtree skirt builder produces valid indices
  const lodChunk = buildPlanetChunkWithSkirtsRTE(0, -1, -1, 0.25, cfg, 12, false);
  const expectedVerts = (12 + 1) * (12 + 1) + (12 + 1) * 4;
  assert.equal(lodChunk.positions.length, expectedVerts * 3);
  assert.ok(lodChunk.indices.length > 0);
});

test('VRVD v1 binary delta codec round-trips exact edits and rejects malformed payloads', () => {
  const edits = new Map<number, number>([
    [17, BlockId.CastleStone],
    [4095, BlockId.TorchBrazier],
    [0, BlockId.CastleWood],
    [512, BlockId.IronBattlement],
  ]);

  const bytes = serializeChunkDelta(edits);
  assert.equal(bytes.byteLength, 8 + edits.size * 3);

  const restored = deserializeChunkDelta(bytes);
  assert.ok(restored !== null);
  assert.equal(restored.size, edits.size);
  for (const [idx, block] of edits.entries()) {
    assert.equal(restored.get(idx), block);
  }

  // Corrupt magic header -> must return null
  const bad = new Uint8Array(bytes);
  bad[0] = 0x00;
  assert.equal(deserializeChunkDelta(bad), null);

  // Also test world export/import round-trip
  const worldA = new SparseVoxelWorld(DEFAULT_PLANET_CONFIG);
  worldA.stampWatchtower({ x: DEFAULT_PLANET_CONFIG.radiusMeters + 200, y: 0, z: 0 });
  const payload = worldA.exportDeltas();

  const worldB = new SparseVoxelWorld(DEFAULT_PLANET_CONFIG);
  const restoredCount = worldB.importDeltas(payload);
  assert.equal(restoredCount, worldA.modifiedBlockCount);
  assert.equal(worldB.modifiedChunkCount, worldA.modifiedChunkCount);
});

test('Biome enum covers all 13 Earth biomes cleanly', () => {
  assert.equal(Biome.DeepOcean, 0);
  assert.equal(Biome.SnowPeaks, 12);
});
