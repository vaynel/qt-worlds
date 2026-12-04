import { SLOPE, SLOPE_COURSES, courseCenter, courseDistance, courseHeight, courseLocal, coursePoint, type SlopeCourseId } from './slopeCourses.js';
export * from './slopeCourses.js';

export const SLOPE_SECONDS = { sled: 9.6, skis: 7.8, board: 8.7 } as const;
export const SLOPE_INPUT_WINDOW_MS = 120;
export type SlopeGear = keyof typeof SLOPE_SECONDS;
export type RideGear = SlopeGear | 'passenger';
export type Direction = -1 | 0 | 1;
export type TurnStrength = .25 | .5 | 1;
export type SlopeAction =
  | { op: 'equip'; gear: SlopeGear; course?: SlopeCourseId }
  | { op: 'join'; driver: string }
  | { op: 'steer'; direction: Direction; pace?: Direction; strength?: TurnStrength; inputSeq?: number; inputAt?: number }
  | { op: 'start' | 'leave' | 'return' };

export interface SlopeRide {
  driver: string;
  name: string;
  passenger: string | null;
  gear: SlopeGear;
  course?: SlopeCourseId;
  startedAt: number | null;
  offset: number;
  direction: Direction;
  strength?: TurnStrength;
  steeredAt: number;
  /** Progress at the last input change, in milliseconds of neutral-speed travel. */
  elapsedMs?: number;
  pace?: Direction;
  /** Across-course travel per metre downhill at the last input change. */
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
    case 'equip':
      if (m.gear !== 'sled' && m.gear !== 'skis' && m.gear !== 'board') return null;
      if (m.course !== undefined && m.course !== 'winter' && m.course !== 'bethlehem' && m.course !== 'library') return null;
      return { op: m.op, gear: m.gear, ...(m.course ? { course: m.course } : {}) };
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
// World-Z helpers retained for callers sampling the original winter run.
export const slopeCenter = (z: number) => SLOPE.start.x + courseCenter(SLOPE_COURSES.winter, z - SLOPE.start.z);
export const slopeHeight = (z: number) => courseHeight(SLOPE_COURSES.winter, z - SLOPE.start.z);
export const slopeDistance = (x: number, z: number) => courseDistance(SLOPE_COURSES.winter, x, z);

export const rideCourse = (ride: SlopeRide) => SLOPE_COURSES[ride.course ?? 'winter'];
const displayedCourse = (ride: SlopeRide) => ride.startedAt === null ? SLOPE_COURSES.winter : rideCourse(ride);
const rideSeconds = (ride: SlopeRide) => SLOPE_SECONDS[ride.gear] * (rideCourse(ride).length / SLOPE_COURSES.winter.length);

const paceRate = (ride: SlopeRide) => 1 + (ride.pace ?? 0) * .4;

export function rideElapsed(ride: SlopeRide, now: number): number {
  if (ride.startedAt === null) return 0;
  if (ride.elapsedMs === undefined) return Math.max(0, now - ride.startedAt);
  return ride.elapsedMs + Math.max(0, now - ride.steeredAt) * paceRate(ride);
}

export function rideFinishAt(ride: SlopeRide) {
  return ride.steeredAt + (rideSeconds(ride) * 1000 - (ride.elapsedMs ?? 0)) / paceRate(ride);
}

// Heading is stored as tan(yaw). Turn response is per second, so braking or
// reaching the fast runout doesn't change how long a small adjustment takes.
const TURN_RATE = 1.16;
const COUNTERSTEER_RATE = 3.8;
const MAX_TANGENT = .95;

export function ridePath(ride: SlopeRide, now: number) {
  const elapsedMs = rideElapsed(ride, now);
  const course = displayedCourse(ride);
  const duration = rideSeconds(ride);
  const t = clamp(elapsedMs / (1000 * duration), 0, 1);
  const start = clamp((ride.elapsedMs ?? 0) / (1000 * duration), 0, 1);
  // Integrate a rising acceleration over the descent. The shorter runs keep
  // the same launch speed and reach 41/18 of that speed at the finish.
  const along = course.length * t * (18 + t * (7 + 3 * t)) / 28;
  const clockRate = paceRate(ride) / duration;
  const speedScale = course.length * clockRate / 28;
  let speed = speedScale * (18 + start * (14 + 9 * start));
  let acceleration = speedScale * clockRate * (14 + 18 * start);
  const jerk = speedScale * clockRate * clockRate * 18;
  let remaining = (t - start) / clockRate;
  let tangent = ride.tangent ?? 0;
  let across = ride.offset;

  // Integrate sideways speed = heading tangent × downhill speed. In each
  // segment the tangent changes linearly and downhill speed quadratically.
  const carve = (seconds: number, turn: number) => {
    const distance = seconds * (speed + seconds * (acceleration / 2 + jerk * seconds / 6));
    const turnDistance = seconds * seconds * (speed / 2 + seconds * (acceleration / 3 + jerk * seconds / 8));
    across += tangent * distance + turn * turnDistance;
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
  const { x, z } = coursePoint(course, along, across);
  return { x, z, along, across, tangent, elapsedMs, finished: t >= 1, offCourse: Math.abs(across - courseCenter(course, along)) > course.width };
}

export function steerRide(ride: SlopeRide, direction: Direction, pace: Direction, now: number, strength: TurnStrength = 1) {
  const path = ridePath(ride, now);
  ride.offset = path.across;
  ride.elapsedMs = path.elapsedMs;
  ride.tangent = path.tangent;
  ride.steeredAt = now;
  ride.direction = direction;
  ride.strength = strength;
  ride.pace = pace;
}

export function slopeSeat(x: number, z: number, yaw: number, passenger = false, course = SLOPE_COURSES.winter) {
  const rear = passenger ? 1.04 : 0;
  x -= Math.sin(yaw) * rear;
  z -= Math.cos(yaw) * rear;
  return { x, y: courseHeight(course, courseLocal(course, x, z).along), z, yaw, speed: 0 };
}

export function ridePose(ride: SlopeRide, now: number, passenger = false) {
  const path = ridePath(ride, now);
  const course = displayedCourse(ride);
  return { ...slopeSeat(path.x, path.z, course.yaw + Math.atan(path.tangent), passenger, course), finished: path.finished, offCourse: path.offCourse };
}

export function dismountPose(end: SlopeEnd, passenger: boolean) {
  if (end.reason === 'offCourse') return { ...SLOPE.start, y: slopeHeight(SLOPE.start.z), yaw: 0, speed: 0 };
  const { x, y, z, yaw, speed } = ridePose(end.ride, end.at, passenger);
  return { x, y, z, yaw, speed };
}
