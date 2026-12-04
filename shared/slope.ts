/** Southeast snow run. The station, terrain and server use the same course. */
export const SLOPE = { start: { x: 24, z: 36 }, end: { x: 24, z: 84 }, reach: 6, width: 7 } as const;
export const SLOPE_SECONDS = { sled: 12, skis: 9, board: 10 } as const;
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

export function rideElapsed(ride: SlopeRide, now: number): number {
  if (ride.startedAt === null) return 0;
  if (ride.elapsedMs === undefined) return Math.max(0, now - ride.startedAt);
  const rate = 1 + (ride.pace ?? 0) * .4;
  return ride.elapsedMs + Math.max(0, now - ride.steeredAt) * rate;
}

const RUN_LENGTH = SLOPE.end.z - SLOPE.start.z;
const CENTER_FREQUENCY = 2 * Math.PI / RUN_LENGTH;
const centerTangent = (z: number) => 4 * CENTER_FREQUENCY * Math.cos((z - SLOPE.start.z) * CENTER_FREQUENCY);
const OFFSET_LIMIT = 4.5;
// A held turn crosses the piste even at its tightest bend. Blend over the first
// metre of travel so changing direction at the crest doesn't pivot a stopped sled.
const STEER_TANGENT = .8;
const TURN_DISTANCE = 1;

function downhillZ(elapsedMs: number, gear: SlopeGear) {
  const t = clamp(elapsedMs / (SLOPE_SECONDS[gear] * 1000), 0, 1);
  return SLOPE.start.z + RUN_LENGTH * t * t * (3 - 2 * t);
}

export function ridePath(ride: SlopeRide, now: number) {
  const elapsedMs = rideElapsed(ride, now);
  const z = downhillZ(elapsedMs, ride.gear);
  const center = slopeCenter(z);
  // An older server still simulates fixed-duration runs and time-based strafing.
  if (ride.elapsedMs === undefined) {
    const offset = clamp(ride.offset + ride.direction * Math.max(0, now - ride.steeredAt) * .0025, -OFFSET_LIMIT, OFFSET_LIMIT);
    return { elapsedMs, z, x: center + offset, offset, tangent: centerTangent(z) };
  }
  const startZ = downhillZ(ride.elapsedMs, ride.gear);
  const distance = z - startZ;
  const steering = ride.direction * STEER_TANGENT;
  const target = steering || centerTangent(z);
  const previous = ride.tangent ?? centerTangent(startZ);
  const change = previous - (steering || centerTangent(startZ));
  const blend = Math.exp(-distance / TURN_DISTANCE);
  const courseX = steering ? slopeCenter(startZ) + steering * distance : center;
  const freeOffset = ride.offset + courseX - center + change * TURN_DISTANCE * (1 - blend);
  const offset = clamp(freeOffset, -OFFSET_LIMIT, OFFSET_LIMIT);
  const tangent = offset !== freeOffset ? centerTangent(z) : target + change * blend;
  return { elapsedMs, z, x: center + offset, offset, tangent };
}

export function ridePose(ride: SlopeRide, now: number, passenger = false) {
  const path = ridePath(ride, now);
  // Turn along the edge as it approaches, so the rear seat doesn't whip around
  // on the frame the lateral position reaches its limit.
  const courseTangent = centerTangent(path.z);
  const across = path.tangent - courseTangent;
  const roomToTurn = OFFSET_LIMIT - Math.sign(across) * path.offset;
  const yaw = Math.atan(courseTangent + across * clamp(roomToTurn / TURN_DISTANCE, 0, 1));
  const rear = passenger ? 1.04 : 0;
  const x = path.x - Math.sin(yaw) * rear;
  const seatZ = path.z - Math.cos(yaw) * rear;
  return { x, y: slopeHeight(seatZ), z: seatZ, yaw, speed: 0, finished: path.elapsedMs >= SLOPE_SECONDS[ride.gear] * 1000 };
}
