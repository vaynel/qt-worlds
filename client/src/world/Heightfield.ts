import { SLOPE, slopeDistance, slopeHeight } from '../../../shared/protocol';
import * as THREE from 'three';
import { createNoise2D, type NoiseFunction2D } from 'simplex-noise';
import { CELL_SIZE, LANDMARKS, PALETTE, PLAZA, SCREENING_CLEARING, WATER_LEVEL, type LandmarkDef } from './config';
import { NAT_SITES } from './nativityLayout';
import { mulberry32 } from './random';

// Leave room for the neighbouring vertices of each 2 m terrain cell. This
// keeps the triangulated ground level across the entire marked piste.
const PISTE_SHOULDER = SLOPE.width + CELL_SIZE * 2;
const BANK_EDGE = PISTE_SHOULDER + 34;
const END_MARGIN = BANK_EDGE + SLOPE.reach;
const SIDE_MARGIN = SLOPE.bend + BANK_EDGE;

export function snowTrailDistance(x: number, z: number): number {
  if (Math.abs(x - SLOPE.start.x) > SIDE_MARGIN || z < SLOPE.start.z - END_MARGIN || z > SLOPE.end.z + END_MARGIN) return Infinity;
  return slopeDistance(x, z);
}

// Keep nearby immutable grid vertices for repeated camera, collision and mesh samples.
// Coordinates tag the slots, so negative coordinates and distant teleports can reuse them.
const GRID_CACHE_SIDE = 64;
const GRID_CACHE_SIZE = GRID_CACHE_SIDE * GRID_CACHE_SIDE;
const PATH_EDGE = 5.5;

interface PathSegment {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  ax: number;
  az: number;
  bx: number;
  bz: number;
  ah: number;
  bh: number;
  lenSq: number;
}

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

// The footpath doubles back on the west shoulder. Each height fraction is
// relative to the plaza and crest, so a change in drop keeps the trail joined.
const APPROACH = [
  [8, 12, 0], [-4, 25, .09], [-10, 40, .24], [-7, 55, .44],
  [2, 62, .62], [10, 53, .84], [13, 43, .95], [18, 35, 1], [24, 34, 1],
] as const;
const APPROACH_BANK = 10;
const minApproachX = Math.min(...APPROACH.map(p => p[0])) - APPROACH_BANK;
const maxApproachX = Math.max(...APPROACH.map(p => p[0])) + APPROACH_BANK;
const minApproachZ = Math.min(...APPROACH.map(p => p[1])) - APPROACH_BANK;
const maxApproachZ = Math.max(...APPROACH.map(p => p[1])) + APPROACH_BANK;
const climb = slopeHeight(SLOPE.start.z) - PLAZA.height;
const approachSegments = APPROACH.slice(1).map(([x, z, fraction], i) => {
  const [ax, az, from] = APPROACH[i];
  const dx = x - ax, dz = z - az;
  return { ax, az, dx, dz, lenSq: dx * dx + dz * dz, height: PLAZA.height + from * climb, rise: (fraction - from) * climb };
});

function approachDistance(x: number, z: number, out: { height: number }): number {
  if (x < minApproachX || x > maxApproachX || z < minApproachZ || z > maxApproachZ) return Infinity;
  let closestSq = APPROACH_BANK * APPROACH_BANK;
  for (const p of approachSegments) {
    const t = Math.min(1, Math.max(0, ((x - p.ax) * p.dx + (z - p.az) * p.dz) / p.lenSq));
    const dx = x - p.ax - t * p.dx, dz = z - p.az - t * p.dz;
    const dSq = dx * dx + dz * dz;
    if (dSq < closestSq) {
      closestSq = dSq;
      out.height = p.height + t * p.rise;
    }
  }
  return Math.sqrt(closestSq);
}

/**
 * The single source of truth for ground height. Both the chunk meshes and the
 * player/camera collision read from here, so what you see is what you stand on.
 *
 * rawHeight() is the continuous function; surfaceHeight() reproduces the exact
 * triangulated mesh surface (grid of CELL_SIZE, split along the a-c diagonal).
 */
export class Heightfield {
  private readonly hills: NoiseFunction2D;
  private readonly detail: NoiseFunction2D;
  private readonly tint: NoiseFunction2D;
  readonly forest: NoiseFunction2D;
  private readonly paths: PathSegment[];
  private readonly gridX = new Int32Array(GRID_CACHE_SIZE);
  private readonly gridZ = new Int32Array(GRID_CACHE_SIZE);
  private readonly gridY = new Float64Array(GRID_CACHE_SIZE).fill(NaN);
  private readonly tmpColor = new THREE.Color();

  constructor(seed: number) {
    // Separate streams per field so they don't line up with each other.
    this.hills = createNoise2D(mulberry32(seed ^ 0x1234567));
    this.detail = createNoise2D(mulberry32(seed ^ 0x2345678));
    this.tint = createNoise2D(mulberry32(seed ^ 0x3456789));
    this.forest = createNoise2D(mulberry32(seed ^ 0x456789a));

    const destinations = LANDMARKS.filter((l) => l.id !== 'plaza');
    this.paths = destinations.map((l) => {
      const dx = l.x - PLAZA.x;
      const dz = l.z - PLAZA.z;
      return {
        minX: Math.min(PLAZA.x, l.x) - PATH_EDGE, maxX: Math.max(PLAZA.x, l.x) + PATH_EDGE,
        minZ: Math.min(PLAZA.z, l.z) - PATH_EDGE, maxZ: Math.max(PLAZA.z, l.z) + PATH_EDGE,
        ax: PLAZA.x,
        az: PLAZA.z,
        bx: l.x,
        bz: l.z,
        ah: PLAZA.height,
        bh: l.height,
        lenSq: dx * dx + dz * dz,
      };
    });
  }

  /** Natural terrain before landmarks/paths are carved in. */
  private natural(x: number, z: number): number {
    let total = 0;
    let amp = 1;
    let freq = 0.0075;
    let norm = 0;
    for (let i = 0; i < 4; i++) {
      total += amp * this.hills(x * freq, z * freq);
      norm += amp;
      amp *= 0.5;
      freq *= 2.1;
    }
    const n = total / norm; // ~[-1, 1]
    // Soft redistribution: broad gentle lowlands, rounded hilltops.
    const shaped = Math.sign(n) * Math.pow(Math.abs(n), 1.25);
    return 2.4 + shaped * 9 + this.detail(x * 0.045, z * 0.045) * 0.5;
  }

  /** 0..1 how strongly a point belongs to a path, plus the path's target height. */
  private landmarkPath(x: number, z: number, out: { weight: number; height: number }): void {
    out.weight = 0;
    out.height = 0;
    for (const p of this.paths) {
      if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ) continue;
      const t = Math.min(
        1,
        Math.max(0, ((x - p.ax) * (p.bx - p.ax) + (z - p.az) * (p.bz - p.az)) / p.lenSq),
      );
      const px = p.ax + (p.bx - p.ax) * t;
      const pz = p.az + (p.bz - p.az) * t;
      const d = Math.hypot(x - px, z - pz);
      const w = 1 - smoothstep(1.6, PATH_EDGE, d);
      if (w > out.weight) {
        out.weight = w;
        out.height = p.ah + (p.bh - p.ah) * smoothstep(0, 1, t);
      }
    }
  }

  private readonly pathTmp = { weight: 0, height: 0 };
  private readonly approachTmp = { height: 0 };

  pathInfo(x: number, z: number, out: { weight: number; height: number }): void {
    this.landmarkPath(x, z, out);
    const d = approachDistance(x, z, this.approachTmp);
    const weight = 1 - smoothstep(1.6, PATH_EDGE, d);
    if (weight > out.weight) {
      out.weight = weight;
      out.height = this.approachTmp.height;
    }
  }

  rawHeight(x: number, z: number): number {
    let h = this.natural(x, z);

    // Paths: a smooth, always-dry ramp between the plaza and each landmark.
    this.landmarkPath(x, z, this.pathTmp);
    if (this.pathTmp.weight > 0) {
      const target = Math.max(this.pathTmp.height, WATER_LEVEL + 0.9);
      h += (target - h) * this.pathTmp.weight * 0.85;
    }

    const distance = snowTrailDistance(x, z);
    if (distance < BANK_EDGE) {
      // A shorter north face keeps the Bethlehem road below the crest.
      // The sides and southern runout blend more broadly.
      const north = Math.max(0, SLOPE.start.z - 2 - z);
      const bank = Math.hypot(distance, north * 2.6);
      h += (slopeHeight(z) - h) * (1 - smoothstep(PISTE_SHOULDER, BANK_EDGE, bank));
    }
    const footpath = approachDistance(x, z, this.approachTmp);
    if (footpath < APPROACH_BANK) {
      const weight = 1 - smoothstep(3, APPROACH_BANK, footpath);
      const outsidePiste = smoothstep(PISTE_SHOULDER, PISTE_SHOULDER + 4, distance);
      h += (this.approachTmp.height - h) * weight * outsidePiste;
    }

    // Landmarks: flatten to their authored height.
    for (const l of LANDMARKS) {
      const range = l.radius + l.falloff;
      if (Math.abs(x - l.x) >= range || Math.abs(z - l.z) >= range) continue;
      const d = Math.hypot(x - l.x, z - l.z);
      const t = 1 - smoothstep(l.radius, l.radius + l.falloff, d);
      if (t > 0) {
        // Lantern hill gets a gentle dome on top instead of a table.
        const target = l.id === 'lanternHill' ? l.height - d * 0.06 : l.height;
        h += (target - h) * t;
      }
    }
    const clearing = SCREENING_CLEARING;
    const range = clearing.radius + clearing.falloff;
    if (Math.abs(x - clearing.x) < range && Math.abs(z - clearing.z) < range) {
      const d = Math.hypot(x - clearing.x, z - clearing.z);
      h += (clearing.height - h) * (1 - smoothstep(clearing.radius, range, d));
    }
    // 성탄 이야기 places (nativityLayout.ts): flat all year, so the season never rebuilds terrain.
    for (const s of NAT_SITES) {
      const range = s.radius + s.falloff;
      if (Math.abs(x - s.x) >= range || Math.abs(z - s.z) >= range) continue;
      const d = Math.hypot(x - s.x, z - s.z);
      const t = 1 - smoothstep(s.radius, s.radius + s.falloff, d);
      if (t > 0) h += (s.height - h) * t;
    }
    return h;
  }

  gridHeight(ix: number, iz: number): number {
    const mask = GRID_CACHE_SIDE - 1;
    const i = (ix & mask) + (iz & mask) * GRID_CACHE_SIDE;
    if (this.gridX[i] === ix && this.gridZ[i] === iz && !Number.isNaN(this.gridY[i])) return this.gridY[i];
    this.gridX[i] = ix;
    this.gridZ[i] = iz;
    const height = this.rawHeight(ix * CELL_SIZE, iz * CELL_SIZE);
    this.gridY[i] = height;
    return height;
  }

  /** Height of the rendered (triangulated) surface at any point. */
  surfaceHeight(x: number, z: number): number {
    const gx = x / CELL_SIZE;
    const gz = z / CELL_SIZE;
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const fx = gx - ix;
    const fz = gz - iz;
    const ha = this.gridHeight(ix, iz);
    const hc = this.gridHeight(ix + 1, iz + 1);
    if (fx >= fz) {
      const hb = this.gridHeight(ix + 1, iz);
      return ha + (hb - ha) * fx + (hc - hb) * fz;
    }
    const hd = this.gridHeight(ix, iz + 1);
    return ha + (hd - ha) * fz + (hc - hd) * fx;
  }

  /** Which landmark (if any) owns this point, for UI and scatter exclusion. */
  landmarkAt(x: number, z: number, extra = 0): LandmarkDef | null {
    for (const l of LANDMARKS) {
      if (Math.hypot(x - l.x, z - l.z) < l.radius + extra) return l;
    }
    return null;
  }

  /** Flat low-poly face colour for a triangle centred at (x, z). */
  faceColor(x: number, z: number, h: number, slope: number, out: THREE.Color): THREE.Color {
    const tint = this.tint(x * 0.02, z * 0.02);
    if (snowTrailDistance(x, z) < SLOPE.width + 1.7 + tint) {
      return out.setHex(tint > .1 ? 0xe5eef0 : 0xd5e6e9);
    }
    if (h < WATER_LEVEL - 0.2) return out.setHex(PALETTE.underwater);
    if (h < WATER_LEVEL + 0.35) return out.setHex(PALETTE.sandWet);
    if (h < WATER_LEVEL + 0.9) return out.setHex(PALETTE.sand);

    this.pathInfo(x, z, this.pathTmp);
    if (this.pathTmp.weight > 0.55) return out.setHex(PALETTE.path);

    if (slope > 0.55) return out.setHex(PALETTE.slope);
    if (tint > 0.25) out.setHex(PALETTE.grassLight);
    else if (tint > -0.3) out.setHex(PALETTE.grassMid);
    else out.setHex(PALETTE.grassDeep);
    // Very subtle per-face variation keeps the facets readable.
    const jitter = (this.detail(x * 0.7, z * 0.7) * 0.5 + 0.5) * 0.06 - 0.03;
    this.tmpColor.copy(out).offsetHSL(0, 0, jitter);
    return out.copy(this.tmpColor);
  }
}
