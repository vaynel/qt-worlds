type Point = { x: number; z: number };
export type SlopeCourseId = 'winter' | 'bethlehem' | 'library';

export interface SlopeCourse {
  id: SlopeCourseId;
  name: string;
  description: string;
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

function course(plan: Omit<SlopeCourse, 'length' | 'forward' | 'right' | 'yaw'>): SlopeCourse {
  const dx = plan.end.x - plan.start.x, dz = plan.end.z - plan.start.z;
  const length = Math.hypot(dx, dz);
  const forward = { x: dx / length, z: dz / length };
  return { ...plan, length, forward, right: { x: forward.z, z: -forward.x }, yaw: Math.atan2(dx, dz) };
}

export const SLOPE_COURSES = {
  winter: course({
    id: 'winter', name: '겨울 숲길', description: '숲 사이로 S자를 그리며 내려가요.',
    start: SLOPE.start, end: SLOPE.end, startHeight: 32.4, endHeight: 2.4, width: SLOPE.width, bend: SLOPE.bend,
  }),
  bethlehem: course({
    id: 'bethlehem', name: '베들레헴', description: '넓은 눈길이 등불을 따라 크게 휘어 마을로 이어져요.',
    start: { x: 79, z: 267 }, end: { x: 79, z: 51 }, startHeight: 27.9, endHeight: 1.9, width: 10, bend: 24,
  }),
  library: course({
    id: 'library', name: '이야기 도서관', description: '가파른 비탈과 완만한 턱을 지나 세 굽이를 번갈아 돌아요.',
    start: { x: -37, z: -292 }, end: { x: -37, z: -52 }, startHeight: 50, endHeight: 4, width: 6.5, bend: 13,
  }),
} satisfies Record<SlopeCourseId, SlopeCourse>;

// Each apex is a fraction of the library run's length and maximum lateral excursion.
export const LIBRARY_APICES = [[0, 0], [.21, 1], [.46, -.85], [.76, .92], [1, 0]] as const;

export function courseCenter(course: SlopeCourse, along: number) {
  const t = Math.max(0, Math.min(1, along / course.length));
  if (course.id === 'bethlehem') return course.bend * Math.sin(Math.PI * t) ** 2;
  if (course.id === 'library') {
    for (let i = 1; i < LIBRARY_APICES.length; i++) {
      const [end, to] = LIBRARY_APICES[i];
      if (t > end) continue;
      const [start, from] = LIBRARY_APICES[i - 1];
      const phase = (t - start) / (end - start);
      return course.bend * (from + (to - from) * (1 - Math.cos(Math.PI * phase)) / 2);
    }
  }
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
  let descent = fall / (1 - ramp);
  // A long, flattening approach to the village; two downhill pitches separated by shelves on the library ridge.
  if (course.id === 'bethlehem') descent += .14 * Math.sin(Math.PI * descent);
  if (course.id === 'library') descent += .05 * Math.sin(4 * Math.PI * descent);
  return course.startHeight - (course.startHeight - course.endHeight) * descent;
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
