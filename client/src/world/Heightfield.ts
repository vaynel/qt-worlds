import { SLOPE, SLOPE_COURSES, courseDistance, courseHeight, courseLocal } from '../../../shared/slopeCourses';
import * as THREE from 'three';
import { createNoise2D, type NoiseFunction2D } from 'simplex-noise';
import { CELL_SIZE, LANDMARKS, PALETTE, PLAZA, SCREENING_CLEARING, WATER_LEVEL, type LandmarkDef } from './config';
import { LIBRARY_DOOR } from '../../../shared/protocol';
import { NAT_SITES } from './nativityLayout';
import { mulberry32 } from './random';

// Include neighbouring vertices of the 2 m terrain grid in the level cross-section.
const WINTER_SHOULDER = SLOPE.width + CELL_SIZE * 2;
const trails = Object.values(SLOPE_COURSES).map(course => {
  const shoulder = course.width + CELL_SIZE * 2;
  const bankEdge = shoulder + 34;
  const skirt = bankEdge + SLOPE.reach;
  const dx = skirt + Math.abs(course.right.x * course.bend);
  const dz = skirt + Math.abs(course.right.z * course.bend);
  return { course, shoulder, bankEdge, minX: Math.min(course.start.x, course.end.x) - dx, maxX: Math.max(course.start.x, course.end.x) + dx,
    minZ: Math.min(course.start.z, course.end.z) - dz, maxZ: Math.max(course.start.z, course.end.z) + dz };
});

function trailDistance(trail: typeof trails[number], x: number, z: number) {
  if (x < trail.minX || x > trail.maxX || z < trail.minZ || z > trail.maxZ) return Infinity;
  return courseDistance(trail.course, x, z);
}

/** Negative inside a marked piste; positive metres beyond the nearest edge. */
export function snowEdgeDistance(x: number, z: number): number {
  let nearest = Infinity;
  for (const trail of trails) nearest = Math.min(nearest, trailDistance(trail, x, z) - trail.course.width);
  return nearest;
}

/** A rider always occupies one piste. Use its local fall line even on a northbound run. */
export function equipmentPitch(x: number, z: number, yaw: number): number {
  for (const trail of trails) {
    const c = trail.course;
    if (trailDistance(trail, x, z) > c.width + 2) continue;
    const { along } = courseLocal(c, x, z);
    return Math.atan((courseHeight(c, along - .5) - courseHeight(c, along + .5)) * Math.cos(yaw - c.yaw));
  }
  return 0;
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

type PathPoint = { x: number; z: number; height: number };

function pathSegment(a: PathPoint, b: PathPoint): PathSegment {
  const dx = b.x - a.x, dz = b.z - a.z;
  return {
    minX: Math.min(a.x, b.x) - PATH_EDGE, maxX: Math.max(a.x, b.x) + PATH_EDGE,
    minZ: Math.min(a.z, b.z) - PATH_EDGE, maxZ: Math.max(a.z, b.z) + PATH_EDGE,
    ax: a.x, az: a.z, bx: b.x, bz: b.z, ah: a.height, bh: b.height, lenSq: dx * dx + dz * dz,
  };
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
const climb = SLOPE_COURSES.winter.startHeight - PLAZA.height;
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

    this.paths = LANDMARKS.filter(l => l.id !== 'plaza').map(l => pathSegment(PLAZA, l));
    // Walk around the library's west wall to the front steps, or past the
    // Bethlehem houses into the village square. The same paths clear trees.
    for (const [course, turns] of [
      [SLOPE_COURSES.library, [[-38, -41], [-33, -36], [-25, -37], [LIBRARY_DOOR.x, LIBRARY_DOOR.z]]],
      [SLOPE_COURSES.bethlehem, [[82, 51], [86, 50], [87, 44], [93, 43]]],
    ] as const) {
      let from = { ...course.end, height: course.endHeight };
      for (const [x, z] of turns) {
        const to = { x, z, height: course.endHeight };
        this.paths.push(pathSegment(from, to));
        from = to;
      }
    }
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

    let winterDistance = Infinity;
    let destinationWeight = 0, destinationHeight = 0;
    for (const trail of trails) {
      const distance = trailDistance(trail, x, z);
      if (distance >= trail.bankEdge) continue;
      const c = trail.course;
      const { along } = courseLocal(c, x, z);
      // Preserve the western approach and the village road below the original crest.
      if (c.id === 'winter') winterDistance = distance;
      const shortFace = c.id === 'winter' ? Math.max(0, -2 - along) * 2.6 : 0;
      const bank = Math.hypot(distance, shortFace);
      const outsideWinter = c.id === 'winter' ? 1 : smoothstep(WINTER_SHOULDER, WINTER_SHOULDER + 5, winterDistance);
      const height = courseHeight(c, along);
      h += (height - h) * (1 - smoothstep(trail.shoulder, trail.bankEdge, bank)) * outsideWinter;
      if (c.id !== 'winter' && distance < trail.shoulder + 3) {
        destinationHeight = height;
        destinationWeight = 1 - smoothstep(trail.shoulder, trail.shoulder + 3, distance);
      }
    }
    const footpath = approachDistance(x, z, this.approachTmp);
    if (footpath < APPROACH_BANK) {
      const weight = 1 - smoothstep(3, APPROACH_BANK, footpath);
      const outsidePiste = smoothstep(WINTER_SHOULDER, WINTER_SHOULDER + 4, winterDistance);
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
    // Destination clearings meet the flat runouts. Their broad falloffs must
    // not pull the last few metres of snow out from under a moving rider.
    return h + (destinationHeight - h) * destinationWeight;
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
    if (snowEdgeDistance(x, z) < 1.7 + tint) {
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
