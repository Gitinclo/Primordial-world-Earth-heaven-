import { sampleEarthPlanet, sampleSurfaceNormal } from './earthTerrain';
import {
  DEFAULT_PLANET_CONFIG,
  type PlanetConfig,
  type Vec3d,
  add3,
  clamp,
  cross3,
  dot3,
  length3,
  normalized3,
  scale3,
  sub3,
} from './planetMath';
import type { SparseVoxelWorld } from './voxelWorld';

export interface CharacterInput {
  forwardAxis: number; // [-1, +1]
  strafeAxis: number;  // [-1, +1]
  yawDeltaRad: number; // + right turn, - left turn
  jumpPressed: boolean;
  jumpHeld: boolean;
  sprint: boolean;
}

/**
 * Pole-safe spherical character controller using parallel transport along the 1,000,000 km sphere.
 * Zero gimbal lock even walking straight over the North or South Pole, with coyote time,
 * jump buffering, walkable slope limiting, radial gravity, and ocean swimming.
 */
export class SphericalCharacterController {
  readonly cfg: PlanetConfig;
  position64: Vec3d;
  velocity64: Vec3d = { x: 0, y: 0, z: 0 };
  up: Vec3d = { x: 0, y: 1, z: 0 };
  forward: Vec3d = { x: 0, y: 0, z: -1 };
  right: Vec3d = { x: 1, y: 0, z: 0 };
  grounded = false;
  swimming = false;
  walkDistance = 0;

  private coyoteTimer = 0;
  private jumpBufferTimer = 0;

  constructor(cfg: PlanetConfig = DEFAULT_PLANET_CONFIG) {
    this.cfg = cfg;
    this.position64 = { x: 0, y: cfg.radiusMeters, z: 0 };
  }

  spawnOnSurface(unitDir: Vec3d, world: SparseVoxelWorld, facingHint?: Vec3d): void {
    this.up = normalized3(unitDir);
    const ref: Vec3d = facingHint ?? (Math.abs(this.up.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 });
    this.right = normalized3(cross3(ref, this.up));
    this.forward = normalized3(cross3(this.up, this.right));

    const baseAlt = sampleEarthPlanet(this.up, this.cfg, true).elevationMeters;
    const probePos = scale3(this.up, this.cfg.radiusMeters + Math.max(0, baseAlt));
    const floorAlt = Math.max(0, world.sampleWalkableFloorAltitude(probePos, 3.0));
    this.position64 = scale3(this.up, this.cfg.radiusMeters + floorAlt);
    this.velocity64 = { x: 0, y: 0, z: 0 };
    this.grounded = true;
    this.swimming = baseAlt < 0;
    this.coyoteTimer = 0.12;
    this.jumpBufferTimer = 0;
  }

  /** Aligns horizontal forward direction toward a world target (e.g. facing the Citadel on spawn). */
  faceWorldPoint(targetPos64: Vec3d): void {
    const toTarget = sub3(targetPos64, this.position64);
    const proj = sub3(toTarget, scale3(this.up, dot3(toTarget, this.up)));
    if (length3(proj) > 1e-6) {
      this.forward = normalized3(proj);
      this.right = normalized3(cross3(this.forward, this.up));
    }
  }

  step(rawDt: number, input: CharacterInput, world: SparseVoxelWorld): { landed: boolean; jumped: boolean } {
    const dt = Math.min(Math.max(rawDt, 1e-4), 0.05);
    const wasGrounded = this.grounded;
    let jumped = false;

    // 1. Apply yaw on local tangent plane around radial up
    if (Math.abs(input.yawDeltaRad) > 1e-12) {
      const c = Math.cos(input.yawDeltaRad);
      const s = Math.sin(input.yawDeltaRad);
      this.forward = normalized3(add3(scale3(this.forward, c), scale3(this.right, s)));
      this.right = normalized3(cross3(this.forward, this.up));
    }

    // 2. Input buffering & coyote timers
    if (input.jumpPressed) {
      this.jumpBufferTimer = 0.12;
    } else if (this.jumpBufferTimer > 0) {
      this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
    }

    if (this.grounded) {
      this.coyoteTimer = 0.10;
    } else if (this.coyoteTimer > 0) {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }

    // 3. Desired tangent velocity
    let wish = add3(scale3(this.forward, input.forwardAxis), scale3(this.right, input.strafeAxis));
    const wishLen = length3(wish);
    if (wishLen > 1e-9) {
      wish = scale3(wish, 1 / Math.max(1, wishLen));
    }

    const speed = this.swimming ? 5.2 : input.sprint ? 14.5 : 7.8;
    let vRadial = dot3(this.velocity64, this.up);
    let vTangent = scale3(wish, speed);

    // 4. Enforce walkable max slope (~46 deg) so player slides along sheer alpine cliffs
    if (this.grounded && !this.swimming && wishLen > 1e-5) {
      const surfN = sampleSurfaceNormal(this.up, this.cfg, 1.5);
      const slopeCos = dot3(surfN, this.up);
      if (slopeCos < 0.694 && dot3(vTangent, surfN) < 0) {
        const uphillTan = normalized3(sub3(surfN, scale3(this.up, slopeCos)));
        vTangent = sub3(vTangent, scale3(uphillTan, dot3(vTangent, uphillTan)));
      }
    }

    // 5. Jump execution (with coyote time + input buffer)
    if (this.jumpBufferTimer > 0 && this.coyoteTimer > 0 && !this.swimming) {
      vRadial = 7.6;
      this.grounded = false;
      this.coyoteTimer = 0;
      this.jumpBufferTimer = 0;
      jumped = true;
    }

    // Variable jump height cut when releasing Space early
    if (!input.jumpHeld && vRadial > 2.5 && !this.swimming) {
      vRadial *= 0.85;
    }

    // 6. Radial spherical gravity or buoyancy
    if (this.swimming) {
      vRadial += (input.jumpHeld ? 4.8 : -1.4) * dt;
      vRadial = clamp(vRadial, -3.5, 4.0);
    } else if (!this.grounded) {
      vRadial -= this.cfg.gravityMps2 * dt;
    }

    // 7. Integrate in double precision
    this.velocity64 = add3(vTangent, scale3(this.up, vRadial));
    this.position64 = add3(this.position64, scale3(this.velocity64, dt));

    const movedTangent = length3(vTangent) * dt;
    if (this.grounded && movedTangent > 1e-5) {
      this.walkDistance += movedTangent;
    }

    // 8. Parallel-transport tangent basis to new spherical radial up (zero pole gimbal lock!)
    const rNow = length3(this.position64);
    const newUp = scale3(this.position64, 1 / rNow);
    const projectedFwd = sub3(this.forward, scale3(newUp, dot3(this.forward, newUp)));
    this.forward = normalized3(projectedFwd);
    this.right = normalized3(cross3(this.forward, newUp));
    this.up = newUp;

    // 9. Resolve walkable floor (procedural Earth terrain + sparse castle blocks) & ocean level
    const floorAlt = world.sampleWalkableFloorAltitude(this.position64, 1.4);
    const currentAlt = rNow - this.cfg.radiusMeters;
    this.swimming = currentAlt < -0.35 && floorAlt < -0.35;

    if (currentAlt <= floorAlt + 0.03 && vRadial <= 0) {
      this.position64 = scale3(this.up, this.cfg.radiusMeters + floorAlt);
      this.velocity64 = sub3(this.velocity64, scale3(this.up, dot3(this.velocity64, this.up)));
      this.grounded = true;
    } else if (this.swimming && currentAlt < -0.5) {
      // Gently float near sea surface when swimming
      this.grounded = false;
    } else {
      this.grounded = false;
    }

    const landed = !wasGrounded && this.grounded;
    return { landed, jumped };
  }

  get altitudeMeters(): number {
    return length3(this.position64) - this.cfg.radiusMeters;
  }
}
