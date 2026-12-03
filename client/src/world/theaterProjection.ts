import * as THREE from 'three';

interface Point { x: number; y: number }

export interface TheaterProjection {
  visibleFraction: number;
  surfaceWidth: number;
  surfaceHeight: number;
  /** Maps the player from (0, 0) in the viewport with transform-origin: 0 0. */
  transform: string;
}

// Keep the iframe's intrinsic size independent of its distance from the camera.
const SURFACE_WIDTH = 640;
const SURFACE_HEIGHT = 360;
const corners = [[0, 0], [SURFACE_WIDTH, 0], [SURFACE_WIDTH, SURFACE_HEIGHT], [0, SURFACE_HEIGHT]] as const;

function area(polygon: readonly Point[]) {
  let twiceArea = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    twiceArea += a.x * b.y - a.y * b.x;
  }
  return twiceArea / 2;
}

/** Clip the projected quadrilateral against a viewport edge (Sutherland–Hodgman). */
function clip(points: readonly Point[], insideDistance: (p: Point) => number): Point[] {
  const output: Point[] = [];
  let previous = points[points.length - 1];
  for (const point of points) {
    const before = insideDistance(previous);
    const after = insideDistance(point);
    if ((before >= 0) !== (after >= 0)) {
      const t = before / (before - after);
      output.push({ x: previous.x + (point.x - previous.x) * t, y: previous.y + (point.y - previous.y) * t });
    }
    if (after >= 0) output.push(point);
    previous = point;
  }
  return output;
}

export class TheaterProjector {
  private readonly localFromPixels = new THREE.Matrix4();
  private readonly clipFromPixels = new THREE.Matrix4();
  private readonly viewportFromPixels = new THREE.Matrix4();
  private readonly homogeneous = new THREE.Vector4();

  constructor(private readonly cloth: THREE.Mesh<THREE.PlaneGeometry>) {
    const { width, height } = cloth.geometry.parameters;
    this.localFromPixels.makeScale(width / SURFACE_WIDTH, -height / SURFACE_HEIGHT, 1);
    this.localFromPixels.setPosition(-width / 2, height / 2, 0);
  }

  project(camera: THREE.Camera, viewport: DOMRectReadOnly): TheaterProjection | null {
    this.cloth.updateWorldMatrix(true, false);
    this.clipFromPixels.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      .multiply(this.cloth.matrixWorld).multiply(this.localFromPixels);
    const halfWidth = viewport.width / 2;
    const halfHeight = viewport.height / 2;
    // CSS and WebGL use the same perspective division. Mapping clip space to CSS
    // pixels before dividing retains depth across the screen, including at an angle.
    this.viewportFromPixels.set(
      halfWidth, 0, 0, viewport.left + halfWidth,
      0, -halfHeight, 0, viewport.top + halfHeight,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ).multiply(this.clipFromPixels);

    const points: Point[] = [];
    for (const [x, y] of corners) {
      const p = this.homogeneous.set(x, y, 0, 1).applyMatrix4(this.viewportFromPixels);
      if (p.w <= 0 || Math.abs(p.z) > p.w) return null;
      points.push({ x: p.x / p.w, y: p.y / p.w });
    }
    const projectedArea = area(points);
    if (projectedArea <= 0) return null; // Behind the cloth, or viewing it edge-on.
    const xs = points.map(p => p.x);
    const ys = points.map(p => p.y);
    const left = Math.min(...xs), right = Math.max(...xs);
    const top = Math.min(...ys), bottom = Math.max(...ys);
    if (right <= viewport.left || left >= viewport.right || bottom <= viewport.top || top >= viewport.bottom) return null;

    let visible = points;
    if (left < viewport.left) visible = clip(visible, p => p.x - viewport.left);
    if (right > viewport.right) visible = clip(visible, p => viewport.right - p.x);
    if (top < viewport.top) visible = clip(visible, p => p.y - viewport.top);
    if (bottom > viewport.bottom) visible = clip(visible, p => viewport.bottom - p.y);
    const visibleFraction = visible === points ? 1 : THREE.MathUtils.clamp(area(visible) / projectedArea, 0, 1);
    if (visibleFraction === 0) return null;

    // Normalise the homogeneous matrix so even small screen-space differences
    // stay precise with the compositor's single-precision transforms.
    this.viewportFromPixels.multiplyScalar(1 / this.viewportFromPixels.elements[15]);
    return {
      visibleFraction,
      surfaceWidth: SURFACE_WIDTH, surfaceHeight: SURFACE_HEIGHT,
      transform: 'matrix3d(' + this.viewportFromPixels.elements.join(',') + ')',
    };
  }
}
