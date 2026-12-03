/** Southeast snow run. The station, terrain and server use the same course. */
export const SLOPE = { start: { x: 24, z: 36 }, end: { x: 24, z: 84 }, reach: 6, width: 7 } as const;
export const SLOPE_SECONDS = { sled: 12, skis: 9, board: 10 } as const;
export type SlopeGear = keyof typeof SLOPE_SECONDS;
export type RideGear = SlopeGear | 'passenger';
export type Direction = -1 | 0 | 1;
export type SlopeAction =
  | { op: 'equip'; gear: SlopeGear }
  | { op: 'join'; driver: string }
  | { op: 'steer'; direction: Direction }
  | { op: 'start' | 'leave' | 'return' };

export interface SlopeRide {
  driver: string;
  name: string;
  passenger: string | null;
  gear: SlopeGear;
  startedAt: number | null;
  offset: number;
  direction: Direction;
  steeredAt: number;
}

export function parseSlopeAction(m: Record<string, unknown>): SlopeAction | null {
  switch (m.op) {
    case 'equip': return m.gear === 'sled' || m.gear === 'skis' || m.gear === 'board' ? { op: m.op, gear: m.gear } : null;
    case 'join': return typeof m.driver === 'string' && m.driver.length > 0 && m.driver.length <= 64 ? { op: m.op, driver: m.driver } : null;
    case 'steer': return m.direction === -1 || m.direction === 0 || m.direction === 1 ? { op: m.op, direction: m.direction } : null;
    case 'start': case 'leave': case 'return': return { op: m.op };
    default: return null;
  }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export function slopeCenter(z: number): number {
  return SLOPE.start.x + 4 * Math.sin(clamp((z - SLOPE.start.z) / (SLOPE.end.z - SLOPE.start.z), 0, 1) * Math.PI * 2);
}

export function slopeHeight(z: number): number {
  const t = clamp((z - SLOPE.start.z) / (SLOPE.end.z - SLOPE.start.z), 0, 1);
  return 11.8 - 9.4 * t * t * (3 - 2 * t);
}

/** Signed distance from the piste's rounded ends and curving centreline. */
export function slopeDistance(x: number, z: number): number {
  return Math.hypot(x - slopeCenter(z), z - clamp(z, SLOPE.start.z - 2, SLOPE.end.z + 2));
}

export function rideOffset(ride: SlopeRide, now: number): number {
  return clamp(ride.offset + ride.direction * Math.max(0, now - ride.steeredAt) * .0025, -4.5, 4.5);
}

export function ridePose(ride: SlopeRide, now: number, passenger = false) {
  const duration = SLOPE_SECONDS[ride.gear] * 1000;
  const t = ride.startedAt === null ? 0 : clamp((now - ride.startedAt) / duration, 0, 1);
  // Ease into the descent at the crest and coast to a stop in the runout.
  const distance = t * t * (3 - 2 * t);
  const z = SLOPE.start.z + (SLOPE.end.z - SLOPE.start.z) * distance;
  const yaw = Math.atan2(slopeCenter(z + .25) - slopeCenter(z - .25), .5);
  const rear = passenger ? 1.04 : 0;
  const x = slopeCenter(z) + rideOffset(ride, now) - Math.sin(yaw) * rear;
  const seatZ = z - Math.cos(yaw) * rear;
  return { x, y: slopeHeight(seatZ), z: seatZ, yaw, speed: 0, finished: t >= 1 };
}
