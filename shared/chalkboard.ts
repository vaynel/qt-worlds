// The board is a single daily drawing. Coordinates are always in board pixels,
// independent of the size of the sheet or the texture in the plaza.
// Keep the original row stride so older clients and saved drawings use the
// same coordinates. The larger slate adds writable rows beneath them.
export const CHALKBOARD = { x: -7, z: 0, reach: 2.6, faceWidth: 5.6, width: 512, height: 384 } as const;
export const CHALKBOARD_BYTES = CHALKBOARD.width * CHALKBOARD.height / 8;
export const CHALK_MAX_POINTS = 128;
// A single straight edge can span the full width of the slate.
export const CHALK_MAX_TRAVEL = 1024;
export function chalkSteps(a: ChalkPoint, b: ChalkPoint): number {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
}
export type ChalkPoint = [number, number];
export type ChalkTool = 'chalk' | 'eraser';
export interface ChalkStroke { tool: ChalkTool; points: ChalkPoint[]; tip?: 'fine' }
export interface ChalkState { day: string; version: number; pixels?: string }

const tipRadius = {
  normal: { chalk: 1.5, eraser: 7 },
  fine: { chalk: 0, eraser: 2 },
};

/** Stamp the round tip along a path, touching only pixels under that tip. */
export function applyChalkStroke(bits: Uint8Array, { tool, points, tip }: ChalkStroke): void {
  const { width, height } = CHALKBOARD;
  const radius = tipRadius[tip ?? 'normal'][tool];
  const dab = (x: number, y: number) => {
    for (let row = Math.max(0, Math.ceil(y - radius)); row <= Math.min(height - 1, Math.floor(y + radius)); row++) {
      const extent = Math.sqrt(radius * radius - (row - y) ** 2);
      const end = Math.min(width - 1, Math.floor(x + extent));
      for (let col = Math.max(0, Math.ceil(x - extent)); col <= end; col++) {
        const i = row * width + col;
        if (tool === 'chalk') bits[i >> 3] |= 1 << (i & 7);
        else bits[i >> 3] &= ~(1 << (i & 7));
      }
    }
  };
  dab(...points[0]);
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i - 1];
    const dx = points[i][0] - x, dy = points[i][1] - y;
    const steps = Math.max(Math.abs(dx), Math.abs(dy));
    for (let j = 1; j <= steps; j++) dab(Math.round(x + dx * j / steps), Math.round(y + dy * j / steps));
  }
}
