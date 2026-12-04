/** Southeast snow run. The station, terrain and server use the same course. */
export const SLOPE = { start: { x: 24, z: 36 }, end: { x: 24, z: 216 }, reach: 6, width: 7, bend: 16 } as const;
export const SLOPE_SECONDS = { sled: 44, skis: 36, board: 40 } as const;
export type SlopeGear = keyof typeof SLOPE_SECONDS;
export type RideGear = SlopeGear | 'passenger';
export type Direction = -1 | 0 | 1;
export type SlopeAction =
  | { op: 'equip'; gear: SlopeGear }
  | { op: 'join'; driver: string }
  | { op: 'steer'; direction: Direction; pace?: Direction }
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
  /** Progress at the last input change, in milliseconds of neutral-speed travel. */
  elapsedMs?: number;
  pace?: Direction;
  /** World X travel per metre downhill at the last input change. */
  tangent?: number;
}

export interface SlopeEnd {
  ride: SlopeRide;
  reason: 'offCourse' | 'finished';
  at: number;
}

const isDirection = (v: unknown): v is Direction => v === -1 || v === 0 || v === 1;

export function parseSlopeAction(m: Record<string, unknown>): SlopeAction | null {
  switch (m.op) {
    case 'equip': return m.gear === 'sled' || m.gear === 'skis' || m.gear === 'board' ? { op: m.op, gear: m.gear } : null;
    case 'join': return typeof m.driver === 'string' && m.driver.length > 0 && m.driver.length <= 64 ? { op: m.op, driver: m.driver } : null;
    case 'steer':
      if (!isDirection(m.direction) || (m.pace !== undefined && !isDirection(m.pace))) return null;
      return { op: m.op, direction: m.direction, pace: m.pace ?? 0 };
    case 'start': case 'leave': case 'return': return { op: m.op };
    default: return null;
  }
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export function slopeCenter(z: number): number {
  const t = clamp((z - SLOPE.start.z) / RUN_LENGTH, 0, 1);
  return SLOPE.start.x + SLOPE.bend * Math.sin(2 * Math.PI * t) * Math.sin(Math.PI * t);
}

export function slopeHeight(z: number): number {
  const t = clamp((z - SLOPE.start.z) / (SLOPE.end.z - SLOPE.start.z), 0, 1);
  return 11.8 - 9.4 * t * t * (3 - 2 * t);
}

/** Signed distance from the piste's rounded ends and curving centreline. */
export function slopeDistance(x: number, z: number): number {
  return Math.hypot(x - slopeCenter(z), z - clamp(z, SLOPE.start.z - 2, SLOPE.end.z + 2));
}

const paceRate = (ride: SlopeRide) => 1 + (ride.pace ?? 0) * .4;

export function rideElapsed(ride: SlopeRide, now: number): number {
  if (ride.startedAt === null) return 0;
  if (ride.elapsedMs === undefined) return Math.max(0, now - ride.startedAt);
  return ride.elapsedMs + Math.max(0, now - ride.steeredAt) * paceRate(ride);
}

export function rideFinishAt(ride: SlopeRide) {
  return ride.steeredAt + (SLOPE_SECONDS[ride.gear] * 1000 - (ride.elapsedMs ?? 0)) / paceRate(ride);
}

const RUN_LENGTH = SLOPE.end.z - SLOPE.start.z;
// A held key progressively changes the heading. tan(yaw) is the distance across
// the piste per metre downhill, so its integral gives the actual path travelled.
const TURN_PER_METRE = .105;
const MAX_TANGENT = .95;

export function ridePath(ride: SlopeRide, now: number) {
  const elapsedMs = rideElapsed(ride, now);
  const duration = SLOPE_SECONDS[ride.gear] * 1000;
  const zAt = (ms: number) => SLOPE.start.z + RUN_LENGTH * clamp(ms / duration, 0, 1);
  const z = zAt(elapsedMs);
  const startZ = zAt(ride.elapsedMs ?? 0);
  const distance = z - startZ;
  const initial = ride.tangent ?? 0;
  const turnRate = ride.direction * TURN_PER_METRE;
  const tangent = clamp(initial + turnRate * distance, -MAX_TANGENT, MAX_TANGENT);
  const turningDistance = turnRate === 0 ? 0 : (tangent - initial) / turnRate;
  const x = SLOPE.start.x + ride.offset + (initial + tangent) * .5 * turningDistance
    + tangent * (distance - turningDistance);
  return { x, z, tangent, elapsedMs, finished: elapsedMs >= duration, offCourse: Math.abs(x - slopeCenter(z)) > SLOPE.width };
}

export function ridePose(ride: SlopeRide, now: number, passenger = false) {
  const path = ridePath(ride, now);
  const yaw = Math.atan(path.tangent);
  const rear = passenger ? 1.04 : 0;
  const x = path.x - Math.sin(yaw) * rear;
  const z = path.z - Math.cos(yaw) * rear;
  return { x, y: slopeHeight(z), z, yaw, speed: 0, finished: path.finished, offCourse: path.offCourse };
}

export function dismountPose(end: SlopeEnd, passenger: boolean) {
  if (end.reason === 'offCourse') return { ...SLOPE.start, y: slopeHeight(SLOPE.start.z), yaw: 0, speed: 0 };
  const { x, y, z, yaw, speed } = ridePose(end.ride, end.at, passenger);
  return { x, y, z, yaw, speed };
}
