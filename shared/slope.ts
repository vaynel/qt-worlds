/** Southeast snow run. The station, terrain and server use the same course. */
export const SLOPE = { start: { x: 24, z: 36 }, end: { x: 24, z: 216 }, reach: 6, width: 7, bend: 16 } as const;
export const SLOPE_SECONDS = { sled: 28.8, skis: 23.4, board: 26.1 } as const;
export const SLOPE_INPUT_WINDOW_MS = 120;
export type SlopeGear = keyof typeof SLOPE_SECONDS;
export type RideGear = SlopeGear | 'passenger';
export type Direction = -1 | 0 | 1;
export type TurnStrength = .25 | .5 | 1;
export type SlopeAction =
  | { op: 'equip'; gear: SlopeGear }
  | { op: 'join'; driver: string }
  | { op: 'steer'; direction: Direction; pace?: Direction; strength?: TurnStrength; inputSeq?: number; inputAt?: number }
  | { op: 'start' | 'leave' | 'return' };

export interface SlopeRide {
  driver: string;
  name: string;
  passenger: string | null;
  gear: SlopeGear;
  startedAt: number | null;
  offset: number;
  direction: Direction;
  strength?: TurnStrength;
  steeredAt: number;
  /** Progress at the last input change, in milliseconds of neutral-speed travel. */
  elapsedMs?: number;
  pace?: Direction;
  /** World X travel per metre downhill at the last input change. */
  tangent?: number;
  /** Last driver input accepted by the server, for local steering prediction. */
  inputSeq?: number;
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
      if (m.strength !== undefined && m.strength !== .25 && m.strength !== .5 && m.strength !== 1) return null;
      if (m.inputAt !== undefined && (typeof m.inputAt !== 'number' || !Number.isFinite(m.inputAt))) return null;
      if (m.inputSeq !== undefined && (typeof m.inputSeq !== 'number' || !Number.isSafeInteger(m.inputSeq) || m.inputSeq <= 0)) return null;
      return { op: m.op, direction: m.direction, pace: m.pace ?? 0,
        ...(m.strength === undefined ? {} : { strength: m.strength }),
        ...(m.inputAt === undefined ? {} : { inputAt: m.inputAt }),
        ...(m.inputSeq === undefined ? {} : { inputSeq: m.inputSeq }) };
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
  // Ease over the first and last eight metres onto the flat platforms. Between them
  // the fall line holds a steady grade that reads clearly from a rider's seat.
  const ramp = 8 / (SLOPE.end.z - SLOPE.start.z);
  const fromEnd = 1 - t;
  const fall = t < ramp ? t * t / (2 * ramp)
    : fromEnd < ramp ? 1 - ramp - fromEnd * fromEnd / (2 * ramp) : t - ramp / 2;
  return 32.4 - 30 * fall / (1 - ramp);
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
// Heading is stored as tan(yaw). Turn response is per second, so braking or
// reaching the fast runout doesn't change how long a small adjustment takes.
const TURN_RATE = 1.16;
const COUNTERSTEER_RATE = 3.8;
const MAX_TANGENT = .95;

export function ridePath(ride: SlopeRide, now: number) {
  const elapsedMs = rideElapsed(ride, now);
  const duration = SLOPE_SECONDS[ride.gear];
  const t = clamp(elapsedMs / (1000 * duration), 0, 1);
  const start = clamp((ride.elapsedMs ?? 0) / (1000 * duration), 0, 1);
  // Integrate a rising acceleration over the descent. The shorter runs keep
  // the same launch speed and reach 41/18 of that speed at the finish.
  const z = SLOPE.start.z + RUN_LENGTH * t * (18 + t * (7 + 3 * t)) / 28;
  const clockRate = paceRate(ride) / duration;
  const speedScale = RUN_LENGTH * clockRate / 28;
  let speed = speedScale * (18 + start * (14 + 9 * start));
  let acceleration = speedScale * clockRate * (14 + 18 * start);
  const jerk = speedScale * clockRate * clockRate * 18;
  let remaining = (t - start) / clockRate;
  let tangent = ride.tangent ?? 0;
  let x = SLOPE.start.x + ride.offset;

  // Integrate sideways speed = heading tangent × downhill speed. In each
  // segment the tangent changes linearly and downhill speed quadratically.
  const carve = (seconds: number, turn: number) => {
    const distance = seconds * (speed + seconds * (acceleration / 2 + jerk * seconds / 6));
    const turnDistance = seconds * seconds * (speed / 2 + seconds * (acceleration / 3 + jerk * seconds / 8));
    x += tangent * distance + turn * turnDistance;
    tangent += turn * seconds;
    speed += seconds * (acceleration + jerk * seconds / 2);
    acceleration += jerk * seconds;
    remaining -= seconds;
  };
  const dir = ride.direction;
  if (dir !== 0) {
    const turn = TURN_RATE * (ride.strength ?? 1);
    const counter = COUNTERSTEER_RATE * (ride.strength ?? 1);
    if (tangent * dir < 0) carve(Math.min(remaining, Math.abs(tangent) / counter), dir * counter);
    const toLimit = Math.abs(dir * MAX_TANGENT - tangent) / turn;
    carve(Math.min(remaining, toLimit), dir * turn);
  }
  carve(remaining, 0);
  return { x, z, tangent, elapsedMs, finished: t >= 1, offCourse: Math.abs(x - slopeCenter(z)) > SLOPE.width };
}

export function steerRide(ride: SlopeRide, direction: Direction, pace: Direction, now: number, strength: TurnStrength = 1) {
  const path = ridePath(ride, now);
  ride.offset = path.x - SLOPE.start.x;
  ride.elapsedMs = path.elapsedMs;
  ride.tangent = path.tangent;
  ride.steeredAt = now;
  ride.direction = direction;
  ride.strength = strength;
  ride.pace = pace;
}

export function slopeSeat(x: number, z: number, yaw: number, passenger = false) {
  const rear = passenger ? 1.04 : 0;
  x -= Math.sin(yaw) * rear;
  z -= Math.cos(yaw) * rear;
  return { x, y: slopeHeight(z), z, yaw, speed: 0 };
}

export function ridePose(ride: SlopeRide, now: number, passenger = false) {
  const path = ridePath(ride, now);
  return { ...slopeSeat(path.x, path.z, Math.atan(path.tangent), passenger), finished: path.finished, offCourse: path.offCourse };
}

export function dismountPose(end: SlopeEnd, passenger: boolean) {
  if (end.reason === 'offCourse') return { ...SLOPE.start, y: slopeHeight(SLOPE.start.z), yaw: 0, speed: 0 };
  const { x, y, z, yaw, speed } = ridePose(end.ride, end.at, passenger);
  return { x, y, z, yaw, speed };
}
