import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  BIOME_NAMES,
  Biome,
  type PlanetLandmark,
  findPlanetLandmarks,
  sampleEarthPlanet,
} from '../planet/earthTerrain';
import {
  DEFAULT_PLANET_CONFIG,
  type PlanetConfig,
  type Vec3d,
  add3,
  clamp,
  cross3,
  dot3,
  faceUVToUnitSphere,
  length3,
  normalized3,
  scale3,
  sub3,
  toRteOffset,
  unitSphereToCubeFace,
  unitSphereToLatLon,
} from '../planet/planetMath';
import {
  BlockId,
  type PersistedWorldDeltaPayload,
  SparseVoxelWorld,
  VOXEL_CHUNK_DIM,
  type VoxelCoord,
  chunkKeyToString,
} from '../planet/voxelWorld';
import {
  type ChunkGeometryData,
  buildGreedyVoxelChunkRTE,
  buildPlanetChunkWithSkirtsRTE,
} from '../planet/greedyMesher';
import { SphericalCharacterController } from '../planet/characterController';
import { PlanetAudioSynth } from '../planet/planetAudio';
import {
  createAtmosphereSkyMaterial,
  createCloudLayerMaterial,
  createOceanMaterial,
  createStoneAshlarBumpTexture,
  createTerrainMicroBumpTexture,
} from './planetShaders';

/** Converts sRGB Uint8 [0..255] vertex colors into true linear Float32 [0..1] for Three.js PBR. */
function srgbBytesToLinearFloat32(srgb: Uint8Array): Float32Array {
  const out = new Float32Array(srgb.length);
  for (let i = 0; i < srgb.length; i++) {
    const c = srgb[i] / 255;
    out[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  return out;
}

export type AppStateMode = 'title' | 'playing' | 'paused';
export type CameraMode = 'walk' | 'fly' | 'orbit';

export interface PlanetTelemetry {
  appState: AppStateMode;
  cameraMode: CameraMode;
  latDeg: number;
  lonDeg: number;
  altitudeMeters: number;
  biomeName: string;
  biomeId: Biome;
  temperatureC: number;
  cubeFaceId: number;
  maxActiveLod: number;
  activeQuadChunks: number;
  modifiedBlocks: number;
  modifiedChunks: number;
  grounded: boolean;
  swimming: boolean;
  worldSeed: number;
  sunAngleDeg: number;
}

const STORAGE_KEY_PREFIX = 'voxel_realms_vrvd_v1_seed_';

// Module-scope reusable scratch objects (zero per-frame GC allocations)
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _m4 = new THREE.Matrix4();
const _q1 = new THREE.Quaternion();
const _upThree = new THREE.Vector3();
const _fwdThree = new THREE.Vector3();
const _rightThree = new THREE.Vector3();
const _sunThree = new THREE.Vector3();

function detectSoftwareWebGL(): boolean {
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

interface QuadNodeEntry {
  key: string;
  faceId: number;
  depth: number;
  qx: number;
  qy: number;
  origin64: Vec3d;
  mesh: THREE.Mesh;
  lastUsedFrame: number;
}

interface VoxelMeshEntry {
  keyStr: string;
  origin64: Vec3d;
  mesh: THREE.Mesh;
}

interface ParticleSlot {
  active: boolean;
  life: number;
  maxLife: number;
  pos64: Vec3d;
  vel: Vec3d;
  color: THREE.Color;
}

export class PlanetSceneEngine {
  readonly cfg: PlanetConfig;
  readonly world: SparseVoxelWorld;
  readonly player: SphericalCharacterController;
  readonly audio = new PlanetAudioSynth();
  readonly landmarks: PlanetLandmark[];
  readonly isSoftwareGl: boolean;

  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly onTelemetry: (t: PlanetTelemetry) => void;

  // Lighting & materials
  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly terrainMaterial: THREE.MeshStandardMaterial;
  private readonly voxelMaterial: THREE.MeshStandardMaterial;
  private readonly oceanMaterial: THREE.ShaderMaterial;
  private readonly cloudMaterial: THREE.ShaderMaterial;
  private readonly skyMaterial: THREE.ShaderMaterial;
  private readonly stoneBumpTexture: THREE.CanvasTexture;
  private readonly terrainBumpTexture: THREE.CanvasTexture;

  // Scene groups & meshes
  private readonly skyDomeMesh: THREE.Mesh;
  private readonly globalOceanMesh: THREE.Mesh;
  private readonly localOceanMesh: THREE.Mesh;
  private readonly cloudMesh: THREE.Mesh;
  private readonly quadtreeGroup = new THREE.Group();
  private readonly voxelGroup = new THREE.Group();
  private readonly propsGroup = new THREE.Group();
  private readonly previewBoxMesh: THREE.LineSegments;
  private readonly citadelBeaconGroup = new THREE.Group();

  // Near-field high-resolution walkable micro-terrain patch
  private nearTerrainMesh: THREE.Mesh | null = null;
  private nearTerrainOrigin64: Vec3d = { x: 0, y: 0, z: 0 };
  private nearTerrainAnchorDir: Vec3d | null = null;

  // Composite procedural pine tree grove around Citadel
  private treeTrunksMesh: THREE.InstancedMesh | null = null;
  private treeCanopyLowMesh: THREE.InstancedMesh | null = null;
  private treeCanopyTopMesh: THREE.InstancedMesh | null = null;
  private treeOrigin64: Vec3d = { x: 0, y: 0, z: 0 };
  private citadelAnchor64: Vec3d = { x: 0, y: 0, z: 0 };

  // Pooled debris particle burst (zero-GC ring buffer)
  private readonly particleCapacity = 48;
  private readonly particles: ParticleSlot[] = [];
  private readonly particleMesh: THREE.InstancedMesh;
  private particleCursor = 0;

  // Quadtree & Voxel chunk caches
  private readonly quadCache = new Map<string, QuadNodeEntry>();
  private readonly voxelCache = new Map<string, VoxelMeshEntry>();
  private readonly pendingQuadQueue: Array<{ faceId: number; depth: number; qx: number; qy: number; dist: number }> = [];
  private readonly pendingQuadSet = new Set<string>();
  private maxActiveLod = 0;
  private activeQuadCount = 0;
  private frameCounter = 0;

  // Runtime state
  private appState: AppStateMode = 'title';
  private cameraMode: CameraMode = 'walk';
  private selectedBlock: BlockId = BlockId.CastleStone;
  private sunAngleRad = 0.62;
  private autoRotateSun = false;

  // Camera state (in float64 world space!)
  private camPos64: Vec3d;
  private camForward: Vec3d = { x: 0, y: 0, z: -1 };
  private camUp: Vec3d = { x: 0, y: 1, z: 0 };
  private camRight: Vec3d = { x: 1, y: 0, z: 0 };
  private pitchRad = -0.04;
  private flyPos64: Vec3d;
  private orbitAzimuth = 0.58;
  private orbitElevation = 0.34;
  private orbitDistanceMeters = 1_320_000_000; // ~820,000 km altitude showing the full 1,000,000 km Earth sphere!
  private titleOrbitAngle = 0.42;
  private targetOrbitDistanceMeters = 1_320_000_000;

  // Input state
  private readonly keysPressed = new Set<string>();
  private jumpJustPressed = false;
  private isPointerDragging = false;
  private pointerDownX = 0;
  private pointerDownY = 0;
  private pointerMovedSq = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private lastFootstepDist = 0;

  // Loop & lifecycle
  private frameId = 0;
  private destroyed = false;
  private lastTickMs = 0;
  private elapsedSeconds = 0;
  private lastTelemetryMs = 0;
  private resizeObserver: ResizeObserver;

  constructor(
    container: HTMLElement,
    onTelemetry: (t: PlanetTelemetry) => void,
    worldSeed = DEFAULT_PLANET_CONFIG.worldSeed,
  ) {
    this.container = container;
    this.onTelemetry = onTelemetry;
    this.cfg = { ...DEFAULT_PLANET_CONFIG, worldSeed };
    this.world = new SparseVoxelWorld(this.cfg);
    this.player = new SphericalCharacterController(this.cfg);
    this.landmarks = findPlanetLandmarks(this.cfg);
    this.isSoftwareGl = detectSoftwareWebGL();

    // 1. Create Three.js WebGLRenderer with logarithmicDepthBuffer for 0.25m .. 4e9m range!
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
      logarithmicDepthBuffer: true,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.dataset.testid = 'planet-webgl-canvas';
    container.appendChild(this.renderer.domElement);

    const w = Math.max(container.clientWidth, 320);
    const h = Math.max(container.clientHeight, 240);
    this.renderer.setSize(w, h, false);

    // 2. Scene, Camera & Calibrated Studio PBR Environment Map
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(60, w / h, 0.25, 4_000_000_000);
    this.camera.position.set(0, 0, 0); // Always locked at GPU origin (RTE)!

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.28;
    pmrem.dispose();

    // 3. Balanced Warm/Cool Planetary Lighting Rig
    this.sunLight = new THREE.DirectionalLight(0xfff1d6, 2.05);
    this.scene.add(this.sunLight);
    this.hemiLight = new THREE.HemisphereLight(0x74a9eb, 0x243022, 0.48);
    this.scene.add(this.hemiLight);

    // 4. Dedicated Ashlar Stone & Organic Terrain Micro-Bump Textures + Materials
    this.stoneBumpTexture = createStoneAshlarBumpTexture(this.renderer);
    this.terrainBumpTexture = createTerrainMicroBumpTexture(this.renderer);
    this.terrainMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.02,
      bumpMap: this.terrainBumpTexture,
      bumpScale: 0.28,
    });
    this.voxelMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.10,
      bumpMap: this.stoneBumpTexture,
      bumpScale: 0.42,
    });

    this.skyMaterial = createAtmosphereSkyMaterial();
    this.oceanMaterial = createOceanMaterial();
    this.cloudMaterial = createCloudLayerMaterial();

    // 5. Sky & Rayleigh/Mie Atmosphere Dome (centered on camera at (0,0,0))
    const skyGeom = new THREE.IcosahedronGeometry(600, 4);
    this.skyDomeMesh = new THREE.Mesh(skyGeom, this.skyMaterial);
    this.skyDomeMesh.frustumCulled = false;
    this.skyDomeMesh.renderOrder = -10;
    this.scene.add(this.skyDomeMesh);

    // 6. Global Ocean Shell + Local Surface Ocean Disc + Cloud Shell
    const oceanGeom = new THREE.SphereGeometry(1, 64, 48);
    this.globalOceanMesh = new THREE.Mesh(oceanGeom, this.oceanMaterial);
    this.globalOceanMesh.scale.setScalar(this.cfg.radiusMeters);
    this.globalOceanMesh.frustumCulled = false;
    this.scene.add(this.globalOceanMesh);

    const localOceanGeom = new THREE.CircleGeometry(14_000, 48);
    this.localOceanMesh = new THREE.Mesh(localOceanGeom, this.oceanMaterial);
    this.localOceanMesh.frustumCulled = false;
    this.localOceanMesh.visible = false;
    this.scene.add(this.localOceanMesh);

    const cloudGeom = new THREE.SphereGeometry(1, 56, 40);
    this.cloudMesh = new THREE.Mesh(cloudGeom, this.cloudMaterial);
    this.cloudMesh.scale.setScalar(this.cfg.radiusMeters * 1.012);
    this.cloudMesh.frustumCulled = false;
    this.cloudMesh.renderOrder = 4;
    this.scene.add(this.cloudMesh);

    this.scene.add(this.quadtreeGroup);
    this.scene.add(this.voxelGroup);
    this.scene.add(this.propsGroup);
    this.scene.add(this.citadelBeaconGroup);

    // 7. Voxel Block Placement Preview Wireframe
    const previewGeom = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.04, 1.04, 1.04));
    const previewMat = new THREE.LineBasicMaterial({
      color: 0xf4c465,
      transparent: true,
      opacity: 0.92,
      depthTest: true,
    });
    this.previewBoxMesh = new THREE.LineSegments(previewGeom, previewMat);
    this.previewBoxMesh.visible = false;
    this.previewBoxMesh.frustumCulled = false;
    this.scene.add(this.previewBoxMesh);

    // 8. Pooled Debris Particles (Zero-GC InstancedMesh)
    const pGeom = new THREE.BoxGeometry(0.16, 0.16, 0.16);
    const pMat = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0.05 });
    this.particleMesh = new THREE.InstancedMesh(pGeom, pMat, this.particleCapacity);
    this.particleMesh.frustumCulled = false;
    for (let i = 0; i < this.particleCapacity; i++) {
      this.particles.push({
        active: false,
        life: 0,
        maxLife: 0.4,
        pos64: { x: 0, y: 0, z: 0 },
        vel: { x: 0, y: 0, z: 0 },
        color: new THREE.Color(0xa8a59e),
      });
      _m4.makeScale(0, 0, 0);
      this.particleMesh.setMatrixAt(i, _m4);
      this.particleMesh.setColorAt(i, new THREE.Color(0xa8a59e));
    }
    this.particleMesh.instanceMatrix.needsUpdate = true;
    if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;
    this.scene.add(this.particleMesh);

    // 9. Spawn Player, Build Starter Crown Citadel & Composite Pine Groves, Restore VRVD Edits
    this.initializeStarterWorld();
    this.camPos64 = { ...this.player.position64 };
    this.flyPos64 = add3(this.player.position64, scale3(this.player.up, 18));

    // Align orbit framing onto the Crown Citadel sunlit hemisphere
    const citadelDir = this.landmarks[0].dir;
    const ll = unitSphereToLatLon(citadelDir);
    this.orbitAzimuth = (ll.lonDeg * Math.PI) / 180 + 0.25;
    this.orbitElevation = clamp((ll.latDeg * Math.PI) / 180 + 0.12, -1.1, 1.1);
    this.titleOrbitAngle = this.orbitAzimuth - 0.18;
    // Set sun angle so the Citadel hemisphere is dramatically illuminated at 3/4 terminator phase!
    this.sunAngleRad = this.orbitAzimuth - 0.55;

    // Pre-build orbital root + depth-1 Quadtree faces so frame 1 is complete and lush!
    this.prewarmOrbitalQuadtree();

    // 10. Event listeners & ResizeObserver
    this.bindEvents();
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.lastTickMs = performance.now();
    this.emitTelemetry(true);
    this.scheduleNextFrame();
  }

  private initializeStarterWorld(): void {
    const citadelLandmark = this.landmarks[0];
    this.player.spawnOnSurface(citadelLandmark.dir, this.world);

    // Place the Crown Citadel Keep 22 m ahead of spawn on a clear highland vista!
    const castleDir = normalized3(add3(this.player.position64, scale3(this.player.forward, 22)));
    const castleElev = sampleEarthPlanet(castleDir, this.cfg, true).elevationMeters;
    this.citadelAnchor64 = scale3(castleDir, this.cfg.radiusMeters + Math.max(2, castleElev));

    this.world.stampCitadel(this.citadelAnchor64);
    this.loadSavedDeltas();

    // Re-orient player facing straight toward the Crown Citadel gatehouse
    this.player.faceWorldPoint(this.citadelAnchor64);

    // Build greedy meshes for all starter & saved castle chunks
    this.rebuildDirtyVoxelChunks();

    // Build composite 3-part pine trees & orbital citadel beacon
    this.buildCompositePineGrove(citadelLandmark.dir, this.citadelAnchor64);
    this.buildOrbitalCitadelBeacon(this.citadelAnchor64);
    this.rebuildNearTerrainMesh(this.player.position64);
  }

  private buildOrbitalCitadelBeacon(anchor64: Vec3d): void {
    this.citadelBeaconGroup.clear();
    const up = normalized3(anchor64);
    const ref: Vec3d = Math.abs(up.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    const right = normalized3(cross3(ref, up));
    const fwd = normalized3(cross3(up, right));

    const ringGeom = new THREE.RingGeometry(14_000_000, 21_000_000, 48);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xf4c465,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeom, ringMat);
    ring.frustumCulled = false;

    const spireGeom = new THREE.CylinderGeometry(1_800_000, 4_500_000, 48_000_000, 12);
    const spireMat = new THREE.MeshBasicMaterial({
      color: 0xf6c96e,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    const spire = new THREE.Mesh(spireGeom, spireMat);
    spire.position.set(0, 0, 24_000_000);
    spire.rotation.x = Math.PI * 0.5;
    spire.frustumCulled = false;

    // Align beacon Z-axis with radial up
    const basisMat = new THREE.Matrix4().makeBasis(
      new THREE.Vector3(right.x, right.y, right.z),
      new THREE.Vector3(fwd.x, fwd.y, fwd.z),
      new THREE.Vector3(up.x, up.y, up.z),
    );
    ring.applyMatrix4(basisMat);
    spire.applyMatrix4(basisMat);
    this.citadelBeaconGroup.add(ring, spire);
  }

  /**
   * Builds a composite 3-part medieval pine grove (bark trunk + broad lower boughs + tapered spire)
   * grounded flush onto the curved planet around the Citadel meadow while keeping the spawn path clear.
   */
  private buildCompositePineGrove(centerDir: Vec3d, castleCenter64: Vec3d): void {
    const up = normalized3(centerDir);
    const ref: Vec3d = Math.abs(up.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    const tU = normalized3(cross3(ref, up));
    const tV = normalized3(cross3(up, tU));

    const elevCenter = sampleEarthPlanet(up, this.cfg, true).elevationMeters;
    this.treeOrigin64 = scale3(up, this.cfg.radiusMeters + elevCenter);

    const treePositions: Array<{ localPos: Vec3d; normal: Vec3d; scale: number; tint: number }> = [];
    for (let i = 0; i < 95; i++) {
      // Deterministic Halton-like scatter ring around meadow (14 m to 95 m radius)
      const angle = i * 2.39996323;
      const dist = 16 + Math.sqrt((i + 1) / 95) * 82;
      const ox = Math.cos(angle) * dist;
      const oz = Math.sin(angle) * dist;

      const worldGuess = add3(this.treeOrigin64, add3(scale3(tU, ox), scale3(tV, oz)));
      const dir = normalized3(worldGuess);
      const sample = sampleEarthPlanet(dir, this.cfg, true);
      if (sample.elevationMeters < 4) continue;

      const exactWorld = scale3(dir, this.cfg.radiusMeters + sample.elevationMeters);
      // Keep player spawn courtyard and Citadel footprint clear!
      if (length3(sub3(exactWorld, this.player.position64)) < 11) continue;
      if (length3(sub3(exactWorld, castleCenter64)) < 15.5) continue;

      treePositions.push({
        localPos: sub3(exactWorld, this.treeOrigin64),
        normal: dir,
        scale: 0.85 + ((i * 37) % 100) / 260,
        tint: ((i * 53) % 100) / 100,
      });
    }

    const count = treePositions.length;
    if (count === 0) return;

    // Part 1: Tapered bark trunk (bottom-pivoted at y=0 -> height 2.4m)
    const trunkGeom = new THREE.CylinderGeometry(0.16, 0.28, 2.4, 7);
    trunkGeom.translate(0, 1.2, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c402c, roughness: 0.92, metalness: 0.02 });

    // Part 2: Lower broad foliage boughs (y=1.6..4.8m)
    const lowGeom = new THREE.ConeGeometry(1.75, 3.2, 7);
    lowGeom.translate(0, 3.2, 0);
    const lowMat = new THREE.MeshStandardMaterial({ color: 0x355e34, roughness: 0.78, metalness: 0.02 });

    // Part 3: Upper tapered pine spire (y=3.4..6.8m, distinct roughness & lighter green)
    const topGeom = new THREE.ConeGeometry(1.22, 3.4, 7);
    topGeom.translate(0, 5.1, 0);
    const topMat = new THREE.MeshStandardMaterial({ color: 0x43743f, roughness: 0.65, metalness: 0.02 });

    this.treeTrunksMesh = new THREE.InstancedMesh(trunkGeom, trunkMat, count);
    this.treeCanopyLowMesh = new THREE.InstancedMesh(lowGeom, lowMat, count);
    this.treeCanopyTopMesh = new THREE.InstancedMesh(topGeom, topMat, count);

    const yAxis = new THREE.Vector3(0, 1, 0);
    const colorTmp = new THREE.Color();

    for (let i = 0; i < count; i++) {
      const t = treePositions[i];
      _v1.set(t.normal.x, t.normal.y, t.normal.z).normalize();
      _q1.setFromUnitVectors(yAxis, _v1);
      _v2.set(t.localPos.x, t.localPos.y, t.localPos.z);
      _v3.set(t.scale, t.scale, t.scale);
      _m4.compose(_v2, _q1, _v3);

      this.treeTrunksMesh.setMatrixAt(i, _m4);
      this.treeCanopyLowMesh.setMatrixAt(i, _m4);
      this.treeCanopyTopMesh.setMatrixAt(i, _m4);

      colorTmp.setHSL(0.31 + (t.tint - 0.5) * 0.05, 0.36, 0.25 + t.tint * 0.12);
      this.treeCanopyLowMesh.setColorAt(i, colorTmp);
      colorTmp.offsetHSL(0.01, 0.04, 0.06);
      this.treeCanopyTopMesh.setColorAt(i, colorTmp);
    }

    for (const mesh of [this.treeTrunksMesh, this.treeCanopyLowMesh, this.treeCanopyTopMesh]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.frustumCulled = false;
      this.propsGroup.add(mesh);
    }
  }

  /**
   * High-resolution floating-origin local walkable terrain patch (260m x 260m, 44x44 quads)
   * centered under the player so ground hills, ridges, and meadows look razor-sharp on foot!
   */
  private rebuildNearTerrainMesh(anchorWorldPos64: Vec3d): void {
    if (this.nearTerrainMesh) {
      this.nearTerrainMesh.geometry.dispose();
      this.scene.remove(this.nearTerrainMesh);
      this.nearTerrainMesh = null;
    }

    const up = normalized3(anchorWorldPos64);
    this.nearTerrainAnchorDir = up;
    const ref: Vec3d = Math.abs(up.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    const tU = normalized3(cross3(ref, up));
    const tV = normalized3(cross3(up, tU));

    const centerSample = sampleEarthPlanet(up, this.cfg, true);
    const originR = this.cfg.radiusMeters + centerSample.elevationMeters;
    this.nearTerrainOrigin64 = scale3(up, originR);

    const grid = 44;
    const stride = grid + 1;
    const spanMeters = 280;
    const halfSpan = spanMeters * 0.5;
    const vertCount = stride * stride;

    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const colors = new Uint8Array(vertCount * 3);

    for (let row = 0; row <= grid; row++) {
      const dv = -halfSpan + (row / grid) * spanMeters;
      for (let col = 0; col <= grid; col++) {
        const du = -halfSpan + (col / grid) * spanMeters;
        const idx = row * stride + col;

        // Project local tangent point onto the true 1,000,000 km sphere!
        const approx = add3(this.nearTerrainOrigin64, add3(scale3(tU, du), scale3(tV, dv)));
        const dir = normalized3(approx);
        const sample = sampleEarthPlanet(dir, this.cfg, true);

        // Subtle outer skirt drop along the perimeter edge so it merges cleanly into Quadtree horizon
        const edgeDist = Math.max(Math.abs(du), Math.abs(dv)) / halfSpan;
        const skirtDrop = edgeDist > 0.92 ? (edgeDist - 0.92) * 140 : 0;
        const r = this.cfg.radiusMeters + sample.elevationMeters - skirtDrop;

        const ptr = idx * 3;
        positions[ptr] = dir.x * r - this.nearTerrainOrigin64.x;
        positions[ptr + 1] = dir.y * r - this.nearTerrainOrigin64.y;
        positions[ptr + 2] = dir.z * r - this.nearTerrainOrigin64.z;

        normals[ptr] = dir.x;
        normals[ptr + 1] = dir.y;
        normals[ptr + 2] = dir.z;

        uvs[idx * 2] = col / grid;
        uvs[idx * 2 + 1] = row / grid;

        colors[ptr] = sample.color[0];
        colors[ptr + 1] = sample.color[1];
        colors[ptr + 2] = sample.color[2];
      }
    }

    // Smooth central-difference normals for crisp sunlit hill shading
    for (let row = 0; row <= grid; row++) {
      for (let col = 0; col <= grid; col++) {
        const iL = row * stride + Math.max(0, col - 1);
        const iR = row * stride + Math.min(grid, col + 1);
        const iD = Math.max(0, row - 1) * stride + col;
        const iU = Math.min(grid, row + 1) * stride + col;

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

    const indices = new Uint16Array(grid * grid * 6);
    let iPtr = 0;
    for (let row = 0; row < grid; row++) {
      for (let col = 0; col < grid; col++) {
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

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geom.setAttribute('color', new THREE.BufferAttribute(srgbBytesToLinearFloat32(colors), 3));
    geom.setIndex(new THREE.BufferAttribute(indices, 1));
    geom.computeBoundingSphere();

    this.nearTerrainMesh = new THREE.Mesh(geom, this.terrainMaterial);
    this.nearTerrainMesh.frustumCulled = false;
    this.nearTerrainMesh.receiveShadow = true;
    this.scene.add(this.nearTerrainMesh);
  }

  private prewarmOrbitalQuadtree(): void {
    // Build all 6 depth-0 root faces + 24 depth-1 orbital patches upfront so the Earth globe is richly detailed immediately
    for (let face = 0; face < 6; face++) {
      this.buildAndStoreQuadNode(face, 0, 0, 0);
      for (let qy = 0; qy < 2; qy++) {
        for (let qx = 0; qx < 2; qx++) {
          this.buildAndStoreQuadNode(face, 1, qx, qy);
        }
      }
    }
  }

  private quadKey(faceId: number, depth: number, qx: number, qy: number): string {
    return `${faceId}:${depth}:${qx}:${qy}`;
  }

  private chunkDataToMesh(data: ChunkGeometryData, material: THREE.Material): THREE.Mesh {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
    geom.setAttribute('color', new THREE.BufferAttribute(srgbBytesToLinearFloat32(data.colors), 3));
    geom.setIndex(new THREE.BufferAttribute(data.indices, 1));
    geom.computeBoundingSphere();
    const mesh = new THREE.Mesh(geom, material);
    mesh.frustumCulled = false;
    return mesh;
  }

  private buildAndStoreQuadNode(faceId: number, depth: number, qx: number, qy: number): QuadNodeEntry {
    const key = this.quadKey(faceId, depth, qx, qy);
    const existing = this.quadCache.get(key);
    if (existing) return existing;

    const size = 2.0 / Math.pow(2, depth);
    const uMin = -1.0 + qx * size;
    const vMin = -1.0 + qy * size;
    // Slight visual relief exaggeration at deep orbital LODs (depth <= 2) so mountain ranges pop cleanly from 800,000 km!
    const reliefScale = depth <= 2 ? 420.0 : depth <= 5 ? 40.0 : 1.0;
    const gridSize = depth <= 1 ? 20 : 14;

    const data = buildPlanetChunkWithSkirtsRTE(
      faceId,
      uMin,
      vMin,
      size,
      this.cfg,
      gridSize,
      depth >= 12,
      reliefScale,
    );
    const mesh = this.chunkDataToMesh(data, this.terrainMaterial);
    mesh.visible = false;
    this.quadtreeGroup.add(mesh);

    const entry: QuadNodeEntry = {
      key,
      faceId,
      depth,
      qx,
      qy,
      origin64: data.chunkOrigin64,
      mesh,
      lastUsedFrame: this.frameCounter,
    };
    this.quadCache.set(key, entry);
    return entry;
  }

  private updateQuadtreeLOD(): void {
    this.frameCounter++;

    // 1. Drain up to 4 pending quadtree chunks per frame (bounded CPU budget -> zero stutter!)
    const budget = this.isSoftwareGl ? 2 : 4;
    if (this.pendingQuadQueue.length > 0) {
      this.pendingQuadQueue.sort((a, b) => a.depth - b.depth || a.dist - b.dist);
      for (let i = 0; i < budget && this.pendingQuadQueue.length > 0; i++) {
        const job = this.pendingQuadQueue.shift()!;
        const k = this.quadKey(job.faceId, job.depth, job.qx, job.qy);
        this.pendingQuadSet.delete(k);
        if (!this.quadCache.has(k)) {
          this.buildAndStoreQuadNode(job.faceId, job.depth, job.qx, job.qy);
        }
      }
    }

    // 2. Hide all cached quadtree meshes, then traverse 6 faces with parent-fallback rendering
    for (const entry of this.quadCache.values()) {
      entry.mesh.visible = false;
    }

    this.maxActiveLod = 0;
    this.activeQuadCount = 0;
    const maxDepth = this.cameraMode === 'orbit' || this.appState === 'title' ? 3 : 14;
    const splitFactor = this.cameraMode === 'orbit' || this.appState === 'title' ? 2.6 : 2.25;

    const selectNode = (faceId: number, depth: number, qx: number, qy: number) => {
      const size = 2.0 / Math.pow(2, depth);
      const uCenter = -1.0 + (qx + 0.5) * size;
      const vCenter = -1.0 + (qy + 0.5) * size;
      const cDir = faceUVToUnitSphere(faceId, uCenter, vCenter);
      const cPos = scale3(cDir, this.cfg.radiusMeters);
      const dist = length3(sub3(this.camPos64, cPos));
      const arc = Math.PI * 0.5 * this.cfg.radiusMeters * (size * 0.5);

      const wantSplit = depth < maxDepth && dist < arc * splitFactor;
      if (wantSplit) {
        const kids: readonly [number, number][] = [
          [qx * 2, qy * 2],
          [qx * 2 + 1, qy * 2],
          [qx * 2, qy * 2 + 1],
          [qx * 2 + 1, qy * 2 + 1],
        ];
        let allReady = true;
        for (const [cx, cy] of kids) {
          const ck = this.quadKey(faceId, depth + 1, cx, cy);
          if (!this.quadCache.has(ck)) {
            allReady = false;
            if (!this.pendingQuadSet.has(ck)) {
              this.pendingQuadSet.add(ck);
              this.pendingQuadQueue.push({ faceId, depth: depth + 1, qx: cx, qy: cy, dist });
            }
          }
        }
        if (allReady) {
          for (const [cx, cy] of kids) {
            selectNode(faceId, depth + 1, cx, cy);
          }
          return;
        }
      }

      const k = this.quadKey(faceId, depth, qx, qy);
      const node = this.quadCache.get(k);
      if (node) {
        node.mesh.visible = true;
        node.lastUsedFrame = this.frameCounter;
        const rte = toRteOffset(node.origin64, this.camPos64);
        node.mesh.position.set(rte.x, rte.y, rte.z);
        if (depth > this.maxActiveLod) this.maxActiveLod = depth;
        this.activeQuadCount++;
      } else if (!this.pendingQuadSet.has(k)) {
        this.pendingQuadSet.add(k);
        this.pendingQuadQueue.push({ faceId, depth, qx, qy, dist });
      }
    };

    for (let face = 0; face < 6; face++) {
      selectNode(face, 0, 0, 0);
    }

    // 3. Evict LRU deep quadtree chunks when cache exceeds cap
    const maxCache = 180;
    if (this.quadCache.size > maxCache) {
      const candidates: QuadNodeEntry[] = [];
      for (const entry of this.quadCache.values()) {
        if (entry.depth > 1 && entry.lastUsedFrame < this.frameCounter - 12) {
          candidates.push(entry);
        }
      }
      candidates.sort((a, b) => a.lastUsedFrame - b.lastUsedFrame);
      const removeCount = Math.min(candidates.length, this.quadCache.size - maxCache);
      for (let i = 0; i < removeCount; i++) {
        const entry = candidates[i];
        entry.mesh.geometry.dispose();
        this.quadtreeGroup.remove(entry.mesh);
        this.quadCache.delete(entry.key);
      }
    }
  }

  private rebuildDirtyVoxelChunks(): void {
    const dirty = this.world.consumeDirtyChunks();
    for (const key of dirty) {
      const keyStr = chunkKeyToString(key);
      const old = this.voxelCache.get(keyStr);
      if (old) {
        old.mesh.geometry.dispose();
        this.voxelGroup.remove(old.mesh);
        this.voxelCache.delete(keyStr);
      }

      const data = buildGreedyVoxelChunkRTE(key, this.world, false);
      if (data.indices.length > 0) {
        const mesh = this.chunkDataToMesh(data, this.voxelMaterial);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.voxelGroup.add(mesh);
        this.voxelCache.set(keyStr, {
          keyStr,
          origin64: data.chunkOrigin64,
          mesh,
        });
      }
    }
  }

  private spawnBlockParticles(worldPos64: Vec3d, blockId: BlockId): void {
    const hex =
      blockId === BlockId.CastleStone
        ? 0xb5b1a8
        : blockId === BlockId.CastleWood
          ? 0x9b6b3e
          : blockId === BlockId.TorchBrazier
            ? 0xffa73b
            : blockId === BlockId.IronBattlement
              ? 0x627082
              : 0x8b7e6d;
    const up = normalized3(worldPos64);
    const ref: Vec3d = Math.abs(up.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    const tU = normalized3(cross3(ref, up));
    const tV = normalized3(cross3(up, tU));

    for (let i = 0; i < 8; i++) {
      const slot = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % this.particleCapacity;
      const a = (i / 8) * Math.PI * 2 + Math.random() * 0.5;
      const spd = 1.6 + Math.random() * 2.4;
      slot.active = true;
      slot.life = 0;
      slot.maxLife = 0.38 + Math.random() * 0.25;
      slot.pos64 = { ...worldPos64 };
      slot.vel = add3(
        add3(scale3(tU, Math.cos(a) * spd), scale3(tV, Math.sin(a) * spd)),
        scale3(up, 2.2 + Math.random() * 2.5),
      );
      slot.color.setHex(hex);
    }
  }

  private updateParticles(dt: number): void {
    let anyChanged = false;
    for (let i = 0; i < this.particleCapacity; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      anyChanged = true;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        _m4.makeScale(0, 0, 0);
        this.particleMesh.setMatrixAt(i, _m4);
        continue;
      }
      const up = normalized3(p.pos64);
      p.vel = sub3(p.vel, scale3(up, 9.8 * dt));
      p.pos64 = add3(p.pos64, scale3(p.vel, dt));

      const rte = toRteOffset(p.pos64, this.camPos64);
      const s = 1 - p.life / p.maxLife;
      _v1.set(rte.x, rte.y, rte.z);
      _q1.identity();
      _v2.set(s, s, s);
      _m4.compose(_v1, _q1, _v2);
      this.particleMesh.setMatrixAt(i, _m4);
      this.particleMesh.setColorAt(i, p.color);
    }
    if (anyChanged) {
      this.particleMesh.instanceMatrix.needsUpdate = true;
      if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;
    }
  }

  // ============================================================================
  // Public Control API (driven by React HUD, keyboard, and World Map)
  // ============================================================================

  setAppState(state: AppStateMode): void {
    this.appState = state;
    document.body.dataset.state = state;
    if (state === 'playing') {
      this.keysPressed.clear();
      this.isPointerDragging = false;
      this.jumpJustPressed = false;
    }
    this.emitTelemetry(true);
  }

  startGame(initialCameraMode: CameraMode = 'walk'): void {
    this.cameraMode = initialCameraMode;
    this.appState = 'playing';
    document.body.dataset.state = 'playing';
    this.keysPressed.clear();
    this.isPointerDragging = false;
    this.jumpJustPressed = false;
    if (initialCameraMode === 'walk') {
      this.pitchRad = 0.04;
    } else if (initialCameraMode === 'orbit') {
      this.orbitDistanceMeters = 1_280_000_000;
      this.targetOrbitDistanceMeters = 1_280_000_000;
    }
    this.audio.playModeShift(initialCameraMode === 'orbit');
    this.emitTelemetry(true);
  }

  setCameraMode(mode: CameraMode): void {
    if (this.cameraMode === mode) return;
    const prev = this.cameraMode;
    this.cameraMode = mode;

    if (mode === 'fly') {
      if (prev === 'walk') {
        this.flyPos64 = add3(this.player.position64, scale3(this.player.up, 18));
      } else {
        // Drop from orbit straight to 140m above current surface point
        const dir = normalized3(this.player.position64);
        const elev = Math.max(0, sampleEarthPlanet(dir, this.cfg, true).elevationMeters);
        this.flyPos64 = scale3(dir, this.cfg.radiusMeters + elev + 140);
      }
      this.camPos64 = { ...this.flyPos64 };
    } else if (mode === 'orbit') {
      const ll = unitSphereToLatLon(this.player.up);
      this.orbitAzimuth = (ll.lonDeg * Math.PI) / 180;
      this.orbitElevation = clamp((ll.latDeg * Math.PI) / 180, -1.2, 1.2);
      this.orbitDistanceMeters = 1_360_000_000;
      this.targetOrbitDistanceMeters = 1_360_000_000;
      const cosE = Math.cos(this.orbitElevation);
      this.camPos64 = {
        x: Math.cos(this.orbitAzimuth) * cosE * this.orbitDistanceMeters,
        y: Math.sin(this.orbitElevation) * this.orbitDistanceMeters,
        z: Math.sin(this.orbitAzimuth) * cosE * this.orbitDistanceMeters,
      };
    } else if (mode === 'walk') {
      // Land cleanly on the surface beneath current fly position or player anchor
      const dir = prev === 'fly' ? normalized3(this.flyPos64) : this.player.up;
      this.player.spawnOnSurface(dir, this.world);
      this.rebuildNearTerrainMesh(this.player.position64);
      this.pitchRad = 0.0;
      this.camPos64 = add3(this.player.position64, scale3(this.player.up, 1.72));
    }

    this.audio.playModeShift(mode === 'orbit');
    this.emitTelemetry(true);
  }

  setSelectedBlock(blockId: BlockId): void {
    this.selectedBlock = blockId;
  }

  setSunAngleDegrees(deg: number): void {
    this.sunAngleRad = (deg * Math.PI) / 180;
    this.emitTelemetry(true);
  }

  setAutoRotateSun(enabled: boolean): void {
    this.autoRotateSun = enabled;
  }

  setMuted(muted: boolean): void {
    this.audio.setMuted(muted);
  }

  teleportToUnitDir(dir: Vec3d, landInWalkMode = true): void {
    const normDir = normalized3(dir);
    this.player.spawnOnSurface(normDir, this.world);
    this.flyPos64 = add3(this.player.position64, scale3(this.player.up, 28));
    this.rebuildNearTerrainMesh(this.player.position64);

    // If returning near the Crown Citadel, face its gatehouse!
    if (length3(sub3(this.player.position64, this.citadelAnchor64)) < 120) {
      this.player.faceWorldPoint(this.citadelAnchor64);
    }

    const ll = unitSphereToLatLon(normDir);
    this.orbitAzimuth = (ll.lonDeg * Math.PI) / 180;
    this.orbitElevation = clamp((ll.latDeg * Math.PI) / 180, -1.2, 1.2);
    // Keep teleported landing spot well-lit by the sun!
    this.sunAngleRad = this.orbitAzimuth - 0.45;

    if (landInWalkMode) {
      this.cameraMode = 'walk';
      this.pitchRad = 0.02;
    }
    this.audio.playModeShift(false);
    this.emitTelemetry(true);
  }

  /** Places or digs a block at the current crosshair target in Walk/Fly mode. */
  performBlockAction(overrideBlock?: BlockId): boolean {
    if (this.appState !== 'playing' || this.cameraMode === 'orbit') return false;
    const blockToApply = overrideBlock ?? this.selectedBlock;
    const targetVc = this.computeTargetVoxel(blockToApply === BlockId.Air);
    if (!targetVc) return false;

    this.world.setVoxel(targetVc, blockToApply);
    this.rebuildDirtyVoxelChunks();
    this.saveDeltas();

    const targetWorld = this.world.voxelToWorldPos(targetVc);
    this.spawnBlockParticles(targetWorld, blockToApply);
    if (blockToApply === BlockId.Air) {
      this.audio.playDigBlock();
    } else {
      this.audio.playPlaceBlock(blockToApply === BlockId.TorchBrazier);
    }
    this.emitTelemetry(true);
    return true;
  }

  stampWatchtowerAhead(): void {
    if (this.appState !== 'playing') return;
    if (this.cameraMode === 'orbit') {
      this.setCameraMode('walk');
    }
    const basePos = this.cameraMode === 'fly' ? this.flyPos64 : this.player.position64;
    const forward = this.cameraMode === 'fly' ? this.camForward : this.player.forward;
    const up = normalized3(basePos);
    const tangentFwd = normalized3(sub3(forward, scale3(up, dot3(forward, up))));
    const aheadDir = normalized3(add3(basePos, scale3(tangentFwd, 9.0)));
    const elev = sampleEarthPlanet(aheadDir, this.cfg, true).elevationMeters;
    const anchor = scale3(aheadDir, this.cfg.radiusMeters + Math.max(0, elev));

    this.world.stampWatchtower(anchor);
    this.rebuildDirtyVoxelChunks();
    this.saveDeltas();
    this.spawnBlockParticles(anchor, BlockId.CastleStone);
    this.audio.playPlaceBlock(false);
    this.emitTelemetry(true);
  }

  resetCastleEdits(): void {
    this.world.clearAllEdits();
    try {
      window.localStorage.removeItem(STORAGE_KEY_PREFIX + this.cfg.worldSeed);
    } catch {
      // Ignore storage errors in restricted contexts
    }
    this.world.stampCitadel(this.citadelAnchor64);
    this.rebuildDirtyVoxelChunks();
    this.emitTelemetry(true);
  }

  private saveDeltas(): void {
    try {
      const payload = this.world.exportDeltas();
      window.localStorage.setItem(STORAGE_KEY_PREFIX + this.cfg.worldSeed, JSON.stringify(payload));
    } catch {
      // Ignore quota / privacy errors
    }
  }

  private loadSavedDeltas(): void {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY_PREFIX + this.cfg.worldSeed);
      if (!raw) return;
      const parsed = JSON.parse(raw) as PersistedWorldDeltaPayload;
      if (parsed && typeof parsed.worldSeed === 'number' && parsed.chunks) {
        this.world.importDeltas(parsed);
      }
    } catch {
      // Ignore malformed stored payloads
    }
  }

  private computeTargetVoxel(isDigging: boolean): VoxelCoord | null {
    const origin = this.camPos64;
    const dir = this.camForward;
    let lastAirVc: VoxelCoord | null = null;

    // Step along view ray up to 8.5 m to find first solid castle block or terrain surface
    for (let dist = 1.6; dist <= 8.5; dist += 0.35) {
      const probe = add3(origin, scale3(dir, dist));
      const vc = this.world.worldPosToVoxel(probe);
      const deltaBlock = this.world.getDeltaVoxel(vc);
      const isSolidDelta = deltaBlock !== undefined && deltaBlock !== BlockId.Air && deltaBlock !== BlockId.Water;
      const sampleElev = sampleEarthPlanet(normalized3(probe), this.cfg, true).elevationMeters;
      const probeAlt = length3(probe) - this.cfg.radiusMeters;
      const hitGround = probeAlt <= sampleElev;

      if (isSolidDelta) {
        return isDigging ? vc : (lastAirVc ?? { ...vc, vz: vc.vz + 1 });
      }
      if (hitGround) {
        return isDigging ? vc : (lastAirVc ?? { ...vc, vz: vc.vz + 1 });
      }
      lastAirVc = vc;
    }

    // Default placement floating 4.2m along ray so players can build bridges & battlements freely
    const fallbackProbe = add3(origin, scale3(dir, 4.2));
    return this.world.worldPosToVoxel(fallbackProbe);
  }

  // ============================================================================
  // Frame Simulation & Rendering Loop
  // ============================================================================

  private scheduleNextFrame(): void {
    if (this.destroyed) return;
    if (this.isSoftwareGl) {
      this.afterDraw(() => this.tick());
    } else {
      this.frameId = requestAnimationFrame(() => this.tick());
    }
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (gl && typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (this.destroyed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const status = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (status === gl.UNSIGNALED) {
          this.frameId = window.setTimeout(poll, 6);
        } else {
          if (sync) gl.deleteSync(sync);
          this.frameId = window.setTimeout(cb, 80);
        }
      };
      this.frameId = window.setTimeout(poll, 6);
    } else {
      this.frameId = window.setTimeout(cb, 80);
    }
  }

  private tick(): void {
    if (this.destroyed) return;
    const now = performance.now();
    const dt = Math.min(Math.max((now - this.lastTickMs) * 0.001, 1e-4), 0.05);
    this.lastTickMs = now;

    if (this.appState !== 'paused') {
      this.elapsedSeconds += dt;
      if (this.autoRotateSun) {
        this.sunAngleRad = (this.sunAngleRad + dt * 0.08) % (Math.PI * 2);
      }
      this.updateSimulation(dt);
      this.updateParticles(dt);
    }

    this.renderFrame();

    if (now - this.lastTelemetryMs > 160) {
      this.emitTelemetry(false);
    }

    this.scheduleNextFrame();
  }

  private updateSimulation(dt: number): void {
    // Keyboard look support (Arrow keys + Q/E roll-free yaw)
    const yawRate = 1.65;
    const pitchRate = 1.25;
    let keyYaw = 0;
    if (this.keysPressed.has('ArrowRight')) keyYaw += yawRate * dt;
    if (this.keysPressed.has('ArrowLeft')) keyYaw -= yawRate * dt;
    if (this.keysPressed.has('ArrowUp')) this.pitchRad = clamp(this.pitchRad + pitchRate * dt, -1.42, 1.42);
    if (this.keysPressed.has('ArrowDown')) this.pitchRad = clamp(this.pitchRad - pitchRate * dt, -1.42, 1.42);

    const fwdAxis = (this.keysPressed.has('KeyW') ? 1 : 0) - (this.keysPressed.has('KeyS') ? 1 : 0);
    const strafeAxis = (this.keysPressed.has('KeyD') ? 1 : 0) - (this.keysPressed.has('KeyA') ? 1 : 0);
    const sprint = this.keysPressed.has('ShiftLeft') || this.keysPressed.has('ShiftRight');
    const jumpHeld = this.keysPressed.has('Space');

    if (this.appState === 'title') {
      // Smooth orbital camera tour circling the sunlit 1,000,000 km Earth-like planet
      this.titleOrbitAngle += dt * 0.045;
      const dist = 1_360_000_000;
      const elev = 0.28 + Math.sin(this.elapsedSeconds * 0.12) * 0.08;
      const cosE = Math.cos(elev);
      this.camPos64 = {
        x: Math.cos(this.titleOrbitAngle) * cosE * dist,
        y: Math.sin(elev) * dist,
        z: Math.sin(this.titleOrbitAngle) * cosE * dist,
      };
      // Offset look slightly left so the planet occupies the right/center two-thirds,
      // leaving calm starry negative space on the left third for the Title Lockup!
      const toCenter = normalized3(scale3(this.camPos64, -1));
      const worldUp: Vec3d = { x: 0, y: 1, z: 0 };
      const right = normalized3(cross3(toCenter, worldUp));
      const trueUp = normalized3(cross3(right, toCenter));
      this.camForward = normalized3(add3(toCenter, scale3(right, -0.17)));
      this.camRight = normalized3(cross3(this.camForward, trueUp));
      this.camUp = normalized3(cross3(this.camRight, this.camForward));
      return;
    }

    if (this.cameraMode === 'walk') {
      const res = this.player.step(
        dt,
        {
          forwardAxis: fwdAxis,
          strafeAxis,
          yawDeltaRad: keyYaw,
          jumpPressed: this.jumpJustPressed,
          jumpHeld,
          sprint,
        },
        this.world,
      );
      this.jumpJustPressed = false;

      if (res.jumped) this.audio.playJump();
      if (res.landed) this.audio.playFootstep(true);
      if (this.player.grounded && this.player.walkDistance - this.lastFootstepDist > 2.4) {
        this.lastFootstepDist = this.player.walkDistance;
        this.audio.playFootstep(false);
      }

      // Subtle gait head-bob synced to distance traveled
      const bob = this.player.grounded ? Math.sin(this.player.walkDistance * 2.1) * 0.06 : 0;
      this.camPos64 = add3(this.player.position64, scale3(this.player.up, 1.72 + bob));
      this.camForward = normalized3(
        add3(scale3(this.player.forward, Math.cos(this.pitchRad)), scale3(this.player.up, Math.sin(this.pitchRad))),
      );
      this.camRight = this.player.right;
      this.camUp = normalized3(cross3(this.camRight, this.camForward));

      // Re-center high-res walkable terrain mesh smoothly whenever walking > 38 m from anchor
      if (
        !this.nearTerrainAnchorDir ||
        length3(sub3(this.player.position64, this.nearTerrainOrigin64)) > 38
      ) {
        this.rebuildNearTerrainMesh(this.player.position64);
      }
    } else if (this.cameraMode === 'fly') {
      if (Math.abs(keyYaw) > 1e-6) {
        const c = Math.cos(keyYaw);
        const s = Math.sin(keyYaw);
        this.player.forward = normalized3(add3(scale3(this.player.forward, c), scale3(this.player.right, s)));
        this.player.right = normalized3(cross3(this.player.forward, this.player.up));
      }

      const currentAlt = Math.max(12, length3(this.flyPos64) - this.cfg.radiusMeters);
      // Logarithmic altitude-scaled flight speed: 35 m/s near castles -> 200,000 km/s in high orbit!
      const flySpeed = clamp(currentAlt * (sprint ? 2.4 : 0.9), 28, 280_000_000);
      const look = normalized3(
        add3(scale3(this.player.forward, Math.cos(this.pitchRad)), scale3(this.player.up, Math.sin(this.pitchRad))),
      );
      const ascend = (jumpHeld ? 1 : 0) - (this.keysPressed.has('KeyC') ? 1 : 0);
      const moveVec = add3(
        add3(scale3(look, fwdAxis), scale3(this.player.right, strafeAxis)),
        scale3(this.player.up, ascend),
      );

      this.flyPos64 = add3(this.flyPos64, scale3(moveVec, flySpeed * dt));

      // Prevent flying underground
      const flyDir = normalized3(this.flyPos64);
      const minR = this.cfg.radiusMeters + Math.max(0, sampleEarthPlanet(flyDir, this.cfg, true).elevationMeters) + 2.5;
      if (length3(this.flyPos64) < minR) {
        this.flyPos64 = scale3(flyDir, minR);
      }

      // Parallel-transport basis as you fly across the 1,000,000 km sphere
      const newUp = normalized3(this.flyPos64);
      this.player.forward = normalized3(sub3(this.player.forward, scale3(newUp, dot3(this.player.forward, newUp))));
      this.player.right = normalized3(cross3(this.player.forward, newUp));
      this.player.up = newUp;

      this.camPos64 = this.flyPos64;
      this.camForward = normalized3(
        add3(scale3(this.player.forward, Math.cos(this.pitchRad)), scale3(this.player.up, Math.sin(this.pitchRad))),
      );
      this.camRight = this.player.right;
      this.camUp = normalized3(cross3(this.camRight, this.camForward));

      if (
        currentAlt < 8_000 &&
        (!this.nearTerrainAnchorDir || length3(sub3(this.flyPos64, this.nearTerrainOrigin64)) > 48)
      ) {
        this.rebuildNearTerrainMesh(this.flyPos64);
      }
    } else {
      // Orbital Explorer mode: WASD / Arrows orbit around the 1,000,000 km globe, W/S or Scroll zoom
      this.orbitAzimuth += (strafeAxis * 0.75 + keyYaw * 0.65) * dt;
      this.orbitElevation = clamp(this.orbitElevation + fwdAxis * 0.55 * dt, -1.42, 1.42);
      const zoomFactor = 1 - Math.exp(-6 * dt);
      this.orbitDistanceMeters += (this.targetOrbitDistanceMeters - this.orbitDistanceMeters) * zoomFactor;

      const cosE = Math.cos(this.orbitElevation);
      this.camPos64 = {
        x: Math.cos(this.orbitAzimuth) * cosE * this.orbitDistanceMeters,
        y: Math.sin(this.orbitElevation) * this.orbitDistanceMeters,
        z: Math.sin(this.orbitAzimuth) * cosE * this.orbitDistanceMeters,
      };

      const toCenter = normalized3(scale3(this.camPos64, -1));
      const worldUp: Vec3d = { x: 0, y: 1, z: 0 };
      this.camRight = normalized3(cross3(toCenter, worldUp));
      this.camUp = normalized3(cross3(this.camRight, toCenter));
      this.camForward = toCenter;
    }
  }

  private renderFrame(): void {
    // 1. Orient RTE camera (always locked at GPU (0, 0, 0)!)
    _rightThree.set(this.camRight.x, this.camRight.y, this.camRight.z);
    _upThree.set(this.camUp.x, this.camUp.y, this.camUp.z);
    _fwdThree.set(-this.camForward.x, -this.camForward.y, -this.camForward.z);
    _m4.makeBasis(_rightThree, _upThree, _fwdThree);
    this.camera.quaternion.setFromRotationMatrix(_m4);
    this.camera.position.set(0, 0, 0);

    // 2. Update Sun & Sky/Atmosphere uniforms (computed in float64!)
    const sunDir: Vec3d = normalized3({
      x: Math.cos(this.sunAngleRad),
      y: 0.34,
      z: Math.sin(this.sunAngleRad),
    });
    _sunThree.set(sunDir.x, sunDir.y, sunDir.z);
    this.sunLight.position.copy(_sunThree).multiplyScalar(100);

    const camR = length3(this.camPos64);
    const camUpDir = scale3(this.camPos64, 1 / Math.max(camR, 1));
    const camAltMeters = camR - this.cfg.radiusMeters;
    const camAltNorm = camAltMeters / this.cfg.radiusMeters;

    this.skyMaterial.uniforms.uSunDir.value.copy(_sunThree);
    this.skyMaterial.uniforms.uCamUpDir.value.set(camUpDir.x, camUpDir.y, camUpDir.z);
    this.skyMaterial.uniforms.uCamAltNorm.value = Math.max(0, camAltNorm);
    this.skyMaterial.uniforms.uTime.value = this.elapsedSeconds;

    // 3. Update Quadtree Cube-Sphere LOD
    this.updateQuadtreeLOD();

    // 4. Update RTE transforms for Ocean, Clouds, Near-Field Terrain, Voxels & Props
    const planetCenterRte = scale3(this.camPos64, -1);
    const isOrbital = camAltMeters > 14_000;

    this.globalOceanMesh.visible = isOrbital;
    this.localOceanMesh.visible = !isOrbital;
    this.oceanMaterial.uniforms.uSunDir.value.copy(_sunThree);
    this.oceanMaterial.uniforms.uTime.value = this.elapsedSeconds;
    this.oceanMaterial.uniforms.uWaveScale.value = isOrbital ? 16.0 : 4200.0;
    this.oceanMaterial.uniforms.uWaveAmp.value = isOrbital ? 0.008 : 0.022;

    if (isOrbital) {
      this.globalOceanMesh.position.set(planetCenterRte.x, planetCenterRte.y, planetCenterRte.z);
    } else {
      // Tangent sea-level ocean disc directly under the player (sub-millimeter precision at beaches!)
      const seaAnchor = scale3(camUpDir, this.cfg.radiusMeters);
      const seaRte = toRteOffset(seaAnchor, this.camPos64);
      this.localOceanMesh.position.set(seaRte.x, seaRte.y, seaRte.z);
      _v1.set(0, 0, 1);
      _v2.set(camUpDir.x, camUpDir.y, camUpDir.z);
      this.localOceanMesh.quaternion.setFromUnitVectors(_v1, _v2);
    }

    // Drifting procedural clouds fade smoothly above 45 km altitude
    const cloudFade = clamp((camAltMeters - 45_000) / 140_000, 0, 1);
    this.cloudMesh.visible = cloudFade > 0.01;
    if (this.cloudMesh.visible) {
      this.cloudMesh.position.set(planetCenterRte.x, planetCenterRte.y, planetCenterRte.z);
      this.cloudMaterial.uniforms.uSunDir.value.copy(_sunThree);
      this.cloudMaterial.uniforms.uTime.value = this.elapsedSeconds;
      this.cloudMaterial.uniforms.uOpacity.value = cloudFade * 0.72;
    }

    // Near-field high-resolution walkable terrain
    if (this.nearTerrainMesh) {
      this.nearTerrainMesh.visible = camAltMeters < 18_000;
      if (this.nearTerrainMesh.visible) {
        const nearRte = toRteOffset(this.nearTerrainOrigin64, this.camPos64);
        this.nearTerrainMesh.position.set(nearRte.x, nearRte.y, nearRte.z);
      }
    }

    // Greedy-meshed Sparse Voxel Castle chunks
    for (const entry of this.voxelCache.values()) {
      const dist = length3(sub3(entry.origin64, this.camPos64));
      entry.mesh.visible = dist < 12_000;
      if (entry.mesh.visible) {
        const rte = toRteOffset(entry.origin64, this.camPos64);
        entry.mesh.position.set(rte.x, rte.y, rte.z);
      }
    }

    // Composite Pine Grove near the Citadel
    const treeDist = length3(sub3(this.treeOrigin64, this.camPos64));
    this.propsGroup.visible = treeDist < 5_000;
    if (this.propsGroup.visible) {
      const rte = toRteOffset(this.treeOrigin64, this.camPos64);
      this.propsGroup.position.set(rte.x, rte.y, rte.z);
    }

    // Orbital Citadel Beacon (visible from space / high altitude so player can spot their fortress!)
    this.citadelBeaconGroup.visible = camAltMeters > 35_000;
    if (this.citadelBeaconGroup.visible) {
      const rte = toRteOffset(this.citadelAnchor64, this.camPos64);
      this.citadelBeaconGroup.position.set(rte.x, rte.y, rte.z);
    }

    // Voxel Placement Preview Box (Walk & Fly modes near surface)
    if (this.appState === 'playing' && this.cameraMode !== 'orbit' && camAltMeters < 200) {
      const targetVc = this.computeTargetVoxel(this.selectedBlock === BlockId.Air);
      if (targetVc) {
        const targetPos = this.world.voxelToWorldPos(targetVc);
        const rte = toRteOffset(targetPos, this.camPos64);
        this.previewBoxMesh.position.set(rte.x, rte.y, rte.z);
        _v1.set(0, 1, 0);
        const up = normalized3(targetPos);
        _v2.set(up.x, up.y, up.z);
        this.previewBoxMesh.quaternion.setFromUnitVectors(_v1, _v2);
        this.previewBoxMesh.visible = true;
      } else {
        this.previewBoxMesh.visible = false;
      }
    } else {
      this.previewBoxMesh.visible = false;
    }

    this.renderer.render(this.scene, this.camera);
  }

  private emitTelemetry(force: boolean): void {
    const now = performance.now();
    if (!force && now - this.lastTelemetryMs < 150) return;
    this.lastTelemetryMs = now;

    const refPos = this.cameraMode === 'walk' ? this.player.position64 : this.camPos64;
    const refDir = normalized3(refPos);
    const ll = unitSphereToLatLon(refDir);
    const fuv = unitSphereToCubeFace(refDir);
    const sample = sampleEarthPlanet(refDir, this.cfg, this.cameraMode === 'walk');
    const altM =
      this.cameraMode === 'walk'
        ? this.player.altitudeMeters
        : length3(this.camPos64) - this.cfg.radiusMeters;

    this.onTelemetry({
      appState: this.appState,
      cameraMode: this.cameraMode,
      latDeg: ll.latDeg,
      lonDeg: ll.lonDeg,
      altitudeMeters: altM,
      biomeName: BIOME_NAMES[sample.biome],
      biomeId: sample.biome,
      temperatureC: sample.temperatureC,
      cubeFaceId: fuv.faceId,
      maxActiveLod: this.maxActiveLod,
      activeQuadChunks: this.activeQuadCount,
      modifiedBlocks: this.world.modifiedBlockCount,
      modifiedChunks: this.world.modifiedChunkCount,
      grounded: this.player.grounded,
      swimming: this.player.swimming,
      worldSeed: this.cfg.worldSeed,
      sunAngleDeg: Math.round((((this.sunAngleRad * 180) / Math.PI) % 360 + 360) % 360),
    });
  }

  // ============================================================================
  // DOM & Input Listeners
  // ============================================================================

  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.code === 'Space' && !this.keysPressed.has('Space')) {
      this.jumpJustPressed = true;
    }
    this.keysPressed.add(e.code);
  };

  private readonly onKeyUp = (e: KeyboardEvent) => {
    this.keysPressed.delete(e.code);
  };

  private readonly onWindowBlur = () => {
    this.keysPressed.clear();
    this.isPointerDragging = false;
  };

  private readonly onVisibilityChange = () => {
    if (document.hidden) {
      this.keysPressed.clear();
      this.isPointerDragging = false;
    }
  };

  private readonly onPointerDown = (e: PointerEvent) => {
    if (this.appState !== 'playing') return;
    if (e.button === 0 || e.button === 2) {
      this.isPointerDragging = true;
      this.pointerDownX = e.clientX;
      this.pointerDownY = e.clientY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.pointerMovedSq = 0;
    }
  };

  private readonly onPointerMove = (e: PointerEvent) => {
    if (!this.isPointerDragging || this.appState !== 'playing') return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.pointerMovedSq += dx * dx + dy * dy;

    if (this.cameraMode === 'orbit') {
      this.orbitAzimuth -= dx * 0.005;
      this.orbitElevation = clamp(this.orbitElevation + dy * 0.005, -1.42, 1.42);
    } else {
      const yaw = dx * 0.0038;
      const c = Math.cos(yaw);
      const s = Math.sin(yaw);
      this.player.forward = normalized3(add3(scale3(this.player.forward, c), scale3(this.player.right, s)));
      this.player.right = normalized3(cross3(this.player.forward, this.player.up));
      this.pitchRad = clamp(this.pitchRad - dy * 0.0036, -1.42, 1.42);
    }
  };

  private readonly onPointerUp = (e: PointerEvent) => {
    if (!this.isPointerDragging) return;
    this.isPointerDragging = false;

    // Treat a clean click (minimal drag) in Walk/Fly mode as place (left) or dig (right)
    if (this.appState === 'playing' && this.cameraMode !== 'orbit' && this.pointerMovedSq < 36) {
      if (e.button === 2) {
        this.performBlockAction(BlockId.Air);
      } else if (e.button === 0) {
        this.performBlockAction();
      }
    }
  };

  private readonly onWheel = (e: WheelEvent) => {
    if (this.appState !== 'playing') return;
    if (this.cameraMode === 'orbit') {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 1.14 : 0.88;
      this.targetOrbitDistanceMeters = clamp(
        this.targetOrbitDistanceMeters * factor,
        this.cfg.radiusMeters * 1.12,
        this.cfg.radiusMeters * 4.6,
      );
    }
  };

  private readonly onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
  };

  private readonly onContextLost = (e: Event) => {
    e.preventDefault();
  };

  private bindEvents(): void {
    const dom = this.renderer.domElement;
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    dom.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    dom.addEventListener('wheel', this.onWheel, { passive: false });
    dom.addEventListener('contextmenu', this.onContextMenu);
    dom.addEventListener('webglcontextlost', this.onContextLost);
  }

  private handleResize(): void {
    const w = Math.max(this.container.clientWidth, 320);
    const h = Math.max(this.container.clientHeight, 240);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  dispose(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    this.resizeObserver.disconnect();

    const dom = this.renderer.domElement;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onWindowBlur);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    dom.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    dom.removeEventListener('wheel', this.onWheel);
    dom.removeEventListener('contextmenu', this.onContextMenu);
    dom.removeEventListener('webglcontextlost', this.onContextLost);

    for (const entry of this.quadCache.values()) {
      entry.mesh.geometry.dispose();
    }
    this.quadCache.clear();

    for (const entry of this.voxelCache.values()) {
      entry.mesh.geometry.dispose();
    }
    this.voxelCache.clear();

    if (this.nearTerrainMesh) {
      this.nearTerrainMesh.geometry.dispose();
    }
    this.skyDomeMesh.geometry.dispose();
    this.globalOceanMesh.geometry.dispose();
    this.localOceanMesh.geometry.dispose();
    this.cloudMesh.geometry.dispose();
    this.previewBoxMesh.geometry.dispose();
    this.particleMesh.geometry.dispose();
    this.terrainMaterial.dispose();
    this.voxelMaterial.dispose();
    this.oceanMaterial.dispose();
    this.cloudMaterial.dispose();
    this.skyMaterial.dispose();
    this.stoneBumpTexture.dispose();
    this.terrainBumpTexture.dispose();
    this.audio.dispose();

    this.renderer.dispose();
    if (dom.parentNode === this.container) {
      this.container.removeChild(dom);
    }
  }
}
