/**
 * 성탄 이야기 places and routes (Nativity.ts draws them in season). Positions are
 * authored here; Heightfield flattens the sites and ChunkManager keeps trees off
 * the sites and the routes all year (just quiet clearings out of season), so
 * nothing ever has to be rebuilt when the season turns.
 *
 * Map: Bethlehem lies south-east of the plaza (under the Star of Bethlehem's
 * direction), the shepherds' field on the slope east of it, Elizabeth's house on
 * the hill south of it; Nazareth is far to the north, the journey road runs
 * north–south east of the campfire, and the magi come from the far east.
 */

export interface NativitySite {
  id: 'bethlehem' | 'field' | 'nazareth' | 'elizabeth';
  name: string;
  subtitle: string;
  x: number;
  z: number;
  /** Fully flattened radius, blend distance and the flat height (like LandmarkDef). */
  radius: number;
  falloff: number;
  height: number;
}

export const NAT_SITES: readonly NativitySite[] = [
  { id: 'bethlehem', name: '베들레헴', subtitle: '다윗의 동네', x: 90, z: 40, radius: 13, falloff: 10, height: 1.9 },
  { id: 'field', name: '목자들의 들판', subtitle: '밤에 양 떼를 지키던 곳', x: 124, z: 58, radius: 9, falloff: 10, height: 2.6 },
  { id: 'nazareth', name: '나사렛', subtitle: '마리아의 집', x: 86, z: -80, radius: 7, falloff: 9, height: 3.6 },
  { id: 'elizabeth', name: '엘리사벳의 집', subtitle: '유대 산골', x: 95, z: 80, radius: 5.5, falloff: 8, height: 4.2 },
];

export const natSite = (id: NativitySite['id']) => NAT_SITES.find((s) => s.id === id)!;

const B = natSite('bethlehem');
const N = natSite('nazareth');
const E = natSite('elizabeth');
const F = natSite('field');

/** Buildings and spots (world coordinates). Yaw: the way the door faces (+z = 0). */
export const NAT_SPOTS = {
  /** Mary's house in Nazareth: door faces south (toward the road). */
  nazarethHouse: { x: N.x, z: N.z - 1.5, yaw: 0, w: 4.4, d: 3.6, h: 2.5 },
  /** In front of the door. */
  nazarethDoor: { x: N.x, z: N.z + 1.2 },
  /** Elizabeth's house on the hill: door faces north (toward Mary's road). */
  elizabethHouse: { x: E.x, z: E.z + 1.2, yaw: Math.PI, w: 4, d: 3.4, h: 2.4 },
  elizabethDoor: { x: E.x, z: E.z - 1.4 },
  /** The inn: door faces north (the road arrives from the north). */
  inn: { x: B.x - 3, z: B.z - 4, yaw: Math.PI, w: 6, d: 4.4, h: 3.4 },
  innDoor: { x: B.x - 3, z: B.z - 6.9 },
  /** The stable: open side faces west, toward the village square. */
  stable: { x: B.x + 7.5, z: B.z + 2.5, yaw: -Math.PI / 2, w: 5.6, d: 4.4, h: 2.8 },
  manger: { x: B.x + 7.8, z: B.z + 2.5 },
  /** The house where the magi find the child (Matthew 2:11): door faces east. */
  house: { x: B.x - 7.5, z: B.z + 5.5, yaw: Math.PI / 2, w: 4, d: 3.6, h: 2.5 },
  houseDoor: { x: B.x - 4.8, z: B.z + 5.5 },
  /** Two more village houses (no story; they make it a village). */
  houses: [
    { x: B.x - 9, z: B.z - 3.5, yaw: Math.PI / 2, w: 3.6, d: 3.2, h: 2.3 },
    { x: B.x + 2.5, z: B.z + 9.5, yaw: Math.PI, w: 3.8, d: 3.2, h: 2.4 },
  ],
  /** The shepherds' night fire and the flock's centre. */
  fieldFire: { x: F.x - 1.5, z: F.z + 0.5 },
  flock: { x: F.x + 2.5, z: F.z - 1 },
};

/** A route as waypoints; Nativity samples a smooth curve through them. */
export interface NativityRouteDef {
  id: 'journey' | 'visit' | 'magi' | 'shepherds' | 'plaza';
  points: readonly [number, number][];
  /** Drawn as a path in season (the shepherds walk straight across their field). */
  path: boolean;
}

export const NAT_ROUTES: readonly NativityRouteDef[] = [
  // Nazareth → Bethlehem's north gate (week 3, with the donkey).
  {
    id: 'journey',
    path: true,
    points: [
      [N.x, N.z + 3],
      [89, -66],
      [94, -48],
      [97, -28],
      [98, -8],
      [96, 12],
      [92, 25],
    ],
  },
  // Mary to Elizabeth (week 2): the same road, then west round the village and up the hill.
  {
    id: 'visit',
    path: true,
    points: [
      [N.x, N.z + 3],
      [89, -66],
      [94, -48],
      [97, -28],
      [98, -8],
      [96, 12],
      [92, 25],
      [80, 31],
      [76, 46],
      [80, 62],
      [89, 72],
      [E.x, E.z - 3.2],
    ],
  },
  // The magi: from the far east, west along the valley to Bethlehem's east side.
  {
    id: 'magi',
    path: true,
    points: [
      [226, 26],
      [205, 29],
      [182, 31],
      [160, 33],
      [140, 36],
      [120, 39],
      [104, 41],
    ],
  },
  // The shepherds: from their field to the stable (Dec 25).
  {
    id: 'shepherds',
    path: true,
    points: [
      [F.x - 3, F.z - 2],
      [114, 51],
      [104, 46],
      [B.x + 4.6, B.z + 2.8],
    ],
  },
  // For players: from the plaza's south-east edge to Bethlehem's west side.
  {
    id: 'plaza',
    path: true,
    points: [
      [14, 7],
      [34, 15],
      [56, 24],
      [72, 31],
      [80, 34],
    ],
  },
];

/** Keep trees and rocks off these (all year): within the site radius + margin, or this close to a route. */
export const NAT_CLEAR_SITE = 4;
export const NAT_CLEAR_ROUTE = 2.6;

/** Is (x, z) inside a nativity clearing (no scattered props)? Cheap: only near the region. */
export function natClearing(x: number, z: number): boolean {
  if (x < 8 || x > 240 || z < -100 || z > 100) return false;
  for (const s of NAT_SITES) {
    const r = s.radius + NAT_CLEAR_SITE;
    if ((x - s.x) * (x - s.x) + (z - s.z) * (z - s.z) < r * r) return true;
  }
  for (const r of NAT_ROUTES) {
    const p = r.points;
    for (let i = 1; i < p.length; i++) {
      const ax = p[i - 1][0];
      const az = p[i - 1][1];
      const dx = p[i][0] - ax;
      const dz = p[i][1] - az;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
      const ex = ax + dx * t - x;
      const ez = az + dz * t - z;
      // The curve bulges a little past the straight segments: a wider margin.
      if (ex * ex + ez * ez < (NAT_CLEAR_ROUTE + 1) * (NAT_CLEAR_ROUTE + 1)) return true;
    }
  }
  return false;
}

/**
 * A route sampled into a smooth (Catmull-Rom) polyline with cumulative lengths,
 * so a distance along it gives a point and a facing without allocating.
 */
export class NatRoute {
  readonly xs: Float64Array;
  readonly zs: Float64Array;
  readonly acc: Float64Array;
  readonly length: number;

  constructor(readonly def: NativityRouteDef, perSegment = 6) {
    const p = def.points;
    const n = (p.length - 1) * perSegment + 1;
    this.xs = new Float64Array(n);
    this.zs = new Float64Array(n);
    this.acc = new Float64Array(n);
    let k = 0;
    for (let i = 0; i < p.length - 1; i++) {
      const p0 = p[Math.max(0, i - 1)];
      const p1 = p[i];
      const p2 = p[i + 1];
      const p3 = p[Math.min(p.length - 1, i + 2)];
      for (let j = 0; j < perSegment; j++) {
        const t = j / perSegment;
        const t2 = t * t;
        const t3 = t2 * t;
        const cr = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
        this.xs[k] = cr(p0[0], p1[0], p2[0], p3[0]);
        this.zs[k] = cr(p0[1], p1[1], p2[1], p3[1]);
        k++;
      }
    }
    this.xs[k] = p[p.length - 1][0];
    this.zs[k] = p[p.length - 1][1];
    for (let i = 1; i < n; i++) this.acc[i] = this.acc[i - 1] + Math.hypot(this.xs[i] - this.xs[i - 1], this.zs[i] - this.zs[i - 1]);
    this.length = this.acc[n - 1];
  }

  /** Point at distance `d` (clamped) into out.x/out.z and the facing yaw (atan2(dx, dz), the avatar convention). */
  at(d: number, out: { x: number; z: number; yaw: number }): void {
    const acc = this.acc;
    const n = acc.length;
    const dd = Math.min(this.length, Math.max(0, d));
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (acc[mid] <= dd) lo = mid;
      else hi = mid;
    }
    const seg = acc[hi] - acc[lo] || 1;
    const t = (dd - acc[lo]) / seg;
    out.x = this.xs[lo] + (this.xs[hi] - this.xs[lo]) * t;
    out.z = this.zs[lo] + (this.zs[hi] - this.zs[lo]) * t;
    out.yaw = Math.atan2(this.xs[hi] - this.xs[lo], this.zs[hi] - this.zs[lo]);
  }
}

export const natRoute = (() => {
  const cache = new Map<NativityRouteDef['id'], NatRoute>();
  return (id: NativityRouteDef['id']): NatRoute => {
    let r = cache.get(id);
    if (!r) {
      r = new NatRoute(NAT_ROUTES.find((d) => d.id === id)!);
      cache.set(id, r);
    }
    return r;
  };
})();
