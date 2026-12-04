type Point = { x: number; z: number };
export type SlopeCourseId = 'winter' | 'bethlehem' | 'library';

export interface SlopeCourse {
  id: SlopeCourseId;
  name: string;
  start: Point;
  end: Point;
  length: number;
  width: number;
  bend: number;
  startHeight: number;
  endHeight: number;
  forward: Point;
  right: Point;
  yaw: number;
}

/** The common equipment station is also the crest of the original winter run. */
export const SLOPE = { start: { x: 24, z: 36 }, end: { x: 24, z: 216 }, reach: 6, width: 7, bend: 16 } as const;

function course(id: SlopeCourseId, name: string, start: Point, end: Point, startHeight: number, endHeight: number, bend: number): SlopeCourse {
  const dx = end.x - start.x, dz = end.z - start.z;
  const length = Math.hypot(dx, dz);
  const forward = { x: dx / length, z: dz / length };
  return { id, name, start, end, length, width: SLOPE.width, bend, startHeight, endHeight, forward,
    right: { x: forward.z, z: -forward.x }, yaw: Math.atan2(dx, dz) };
}

export const SLOPE_COURSES = {
  winter: course('winter', '겨울 숲길', SLOPE.start, SLOPE.end, 32.4, 2.4, SLOPE.bend),
  bethlehem: course('bethlehem', '베들레헴', { x: 79, z: 231 }, { x: 79, z: 51 }, 31.9, 1.9, -12),
  library: course('library', '이야기 도서관', { x: -37, z: -232 }, { x: -37, z: -52 }, 34, 4, 12),
} satisfies Record<SlopeCourseId, SlopeCourse>;

export function courseCenter(course: SlopeCourse, along: number) {
  const t = Math.max(0, Math.min(1, along / course.length));
  return course.bend * Math.sin(2 * Math.PI * t) * Math.sin(Math.PI * t);
}

export function coursePoint(course: SlopeCourse, along: number, across = courseCenter(course, along)): Point {
  return {
    x: course.start.x + course.forward.x * along + course.right.x * across,
    z: course.start.z + course.forward.z * along + course.right.z * across,
  };
}

export function courseLocal(course: SlopeCourse, x: number, z: number) {
  const dx = x - course.start.x, dz = z - course.start.z;
  return { along: dx * course.forward.x + dz * course.forward.z, across: dx * course.right.x + dz * course.right.z };
}

export function courseHeight(course: SlopeCourse, along: number) {
  const t = Math.max(0, Math.min(1, along / course.length));
  // The first and last eight metres ease onto the flat platforms.
  const ramp = 8 / course.length;
  const fromEnd = 1 - t;
  const fall = t < ramp ? t * t / (2 * ramp)
    : fromEnd < ramp ? 1 - ramp - fromEnd * fromEnd / (2 * ramp) : t - ramp / 2;
  return course.startHeight - (course.startHeight - course.endHeight) * fall / (1 - ramp);
}

/** Distance from the marked centreline, with rounded ends around the platforms. */
export function courseDistance(course: SlopeCourse, x: number, z: number) {
  const { along, across } = courseLocal(course, x, z);
  return Math.hypot(across - courseCenter(course, along), along - Math.max(-2, Math.min(course.length + 2, along)));
}

const courses = Object.values(SLOPE_COURSES);

export function canReturnToSlopeStation(x: number, z: number, dismount?: Point) {
  return (!!dismount && Math.hypot(x - dismount.x, z - dismount.z) <= SLOPE.reach) ||
    courses.some(c => Math.hypot(x - c.end.x, z - c.end.z) <= c.width + 2 ||
    (c.id !== 'winter' && Math.hypot(x - c.start.x, z - c.start.z) <= c.width + 2));
}
