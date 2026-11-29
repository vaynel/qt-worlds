import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { kstDateOf, PLAZA as PLAZA_CENTRE } from '../../../shared/protocol';
import { adventOf, type AdventInfo } from './advent';
import type { CircleCollider } from './ChunkManager';
import type { Heightfield } from './Heightfield';
import { patchSurface } from './surface';

export type Season = 'spring' | 'summer' | 'autumn' | 'winter';

export interface SeasonInfo {
  season: Season;
  month: number;
  day: number;
  /** Inside the Advent–Epiphany window (Christmas decorations show). */
  christmas: boolean;
  /** Advent / Christmas / afterglow details (advent.ts). */
  advent: AdventInfo;
}

/** Season by the KST calendar date (independent of the weather). */
export function seasonOf(ms: number): SeasonInfo {
  const date = kstDateOf(ms);
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const season: Season = month >= 3 && month <= 5 ? 'spring' : month >= 6 && month <= 8 ? 'summer' : month >= 9 && month <= 11 ? 'autumn' : 'winter';
  const advent = adventOf(ms);
  return { season, month, day, christmas: advent.phase !== 'none', advent };
}

/**
 * Static seasonal decorations: a few pink blossom trees near the plaza (spring).
 * Built once, merged per material, and only shown in their season. The
 * Advent–Christmas decorations live in Christmas.ts.
 */
export class SeasonDecor {
  readonly group = new THREE.Group();
  private readonly blossoms = new THREE.Group();
  private readonly treeColliders: CircleCollider[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  /** Blossom tree spots (debug and screenshots). */
  readonly blossomSpots: { x: number; z: number }[] = [];

  constructor(
    private readonly field: Heightfield,
    private readonly colliders: CircleCollider[],
  ) {
    this.group.name = 'season-decor';
    this.blossoms.visible = false;
    this.group.add(this.blossoms);
    this.buildBlossoms();
  }

  private keep<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  /** Five blossom trees just outside the plaza ring, off the paths and the water. */
  private buildBlossoms() {
    const out = { weight: 0, height: 0 };
    const trunks: THREE.BufferGeometry[] = [];
    const crowns: THREE.BufferGeometry[] = [];
    const crowns2: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 40 && this.blossomSpots.length < 5; i++) {
      const a = i * 2.39996 + 0.4; // golden-angle walk around the plaza
      const r = 18 + (i % 3) * 1.6;
      const x = PLAZA_CENTRE.x + Math.cos(a) * r;
      const z = PLAZA_CENTRE.z + Math.sin(a) * r;
      this.field.pathInfo(x, z, out);
      const y = this.field.surfaceHeight(x, z);
      if (out.weight > 0.02 || y < 0.6) continue;
      if (this.blossomSpots.some((s) => Math.hypot(s.x - x, s.z - z) < 7)) continue;
      this.blossomSpots.push({ x, z });
      const s = 0.9 + ((i * 37) % 10) / 25;
      trunks.push(new THREE.CylinderGeometry(0.13 * s, 0.22 * s, 2.2 * s, 6).translate(x, y + 1.1 * s - 0.1, z));
      const blob = (dx: number, dy: number, dz: number, rr: number, list: THREE.BufferGeometry[]) =>
        list.push(new THREE.IcosahedronGeometry(rr * s, 0).translate(x + dx * s, y + dy * s, z + dz * s));
      blob(0, 2.6, 0, 1.25, crowns);
      blob(0.85, 2.2, 0.3, 0.85, crowns2);
      blob(-0.7, 2.3, -0.45, 0.9, crowns);
      blob(0.1, 3.25, -0.2, 0.75, crowns2);
      this.treeColliders.push({ x, z, r: 0.35 * s });
    }
    const add = (list: THREE.BufferGeometry[], mat: THREE.Material) => {
      if (!list.length) return;
      const g = this.keep(mergeGeometries(list.map((g) => (g.index ? g.toNonIndexed() : g)))!);
      g.computeVertexNormals();
      for (const x of list) x.dispose();
      const m = new THREE.Mesh(g, mat);
      m.castShadow = true;
      this.blossoms.add(m);
    };
    add(trunks, patchSurface(new THREE.MeshLambertMaterial({ color: 0x7a4e3a, flatShading: true }), 'solid'));
    add(crowns, patchSurface(new THREE.MeshLambertMaterial({ color: 0xf6b9cb, flatShading: true }), 'solid'));
    add(crowns2, patchSurface(new THREE.MeshLambertMaterial({ color: 0xfbd5e0, flatShading: true }), 'solid'));
  }

  apply(info: SeasonInfo) {
    const spring = info.season === 'spring';
    if (spring !== this.blossoms.visible) {
      this.blossoms.visible = spring;
      for (const t of this.treeColliders) {
        const i = this.colliders.indexOf(t);
        if (spring && i < 0) this.colliders.push(t);
        else if (!spring && i >= 0) this.colliders.splice(i, 1);
      }
    }
  }

  describe() {
    return { blossoms: this.blossoms.visible ? this.blossomSpots.length : 0 };
  }

  dispose() {
    for (const g of this.geometries) g.dispose();
  }
}
