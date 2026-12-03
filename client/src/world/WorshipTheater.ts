import * as THREE from 'three';
import { WORSHIP_SITE } from '../../../shared/protocol';
import type { Heightfield } from './Heightfield';
import { UI_FONT } from './labels';
import { TheaterProjector } from './theaterProjection';

const WIDTH = 9.6;
const HEIGHT = WIDTH * 9 / 16;
const SIGN_X = -2.5;
const SIGN_Z = 2.8;

/** A dusk landscape printed on the projection cloth; also visible before anyone requests a song. */
function poster(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 768;
  canvas.height = 432;
  const ctx = canvas.getContext('2d')!;
  const sky = ctx.createLinearGradient(0, 0, 0, 432);
  sky.addColorStop(0, '#183e49');
  sky.addColorStop(0.65, '#345e5d');
  sky.addColorStop(1, '#ebba87');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 768, 432);

  ctx.fillStyle = '#ffe5a5';
  ctx.beginPath();
  ctx.arc(610, 235, 38, 0, Math.PI * 2);
  ctx.fill();
  for (const [x, y, r] of [[142, 65, 2], [280, 50, 2], [533, 72, 3], [650, 43, 2], [470, 115, 2]]) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const hill = (colour: string, points: number[][]) => {
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.moveTo(0, 432);
    for (const [x, y] of points) ctx.lineTo(x, y);
    ctx.lineTo(768, 432);
    ctx.fill();
  };
  hill('#49736a', [[0, 341], [175, 263], [345, 320], [537, 246], [695, 286], [768, 252]]);
  hill('#284e48', [[0, 298], [131, 350], [272, 297], [460, 359], [615, 284], [768, 337]]);
  hill('#1b3937', [[0, 376], [141, 332], [326, 385], [491, 340], [672, 384], [768, 349]]);
  ctx.fillStyle = '#fff2d4';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `650 62px ${UI_FONT}`;
  ctx.fillText('찬양 상영터', 384, 180);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function signTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 384;
  canvas.height = 118;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#f6e6bd';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#48382b';
  ctx.font = `700 49px ${UI_FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('찬양 듣기 · 신청', 192, 60);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** The screen faces the fire (+z), hovering above the path to a small wooden request board. */
export class WorshipTheater {
  readonly group = new THREE.Group();
  readonly signCollider = { x: WORSHIP_SITE.x + SIGN_X, z: WORSHIP_SITE.z + SIGN_Z, r: 0.42 };
  private readonly front: THREE.Mesh<THREE.PlaneGeometry>;
  private readonly sign: THREE.Mesh;
  private readonly projector: TheaterProjector;

  constructor(field: Heightfield) {
    const { x, z } = WORSHIP_SITE;
    const ground = field.surfaceHeight(x, z);
    const centre = ground + 1.65 + HEIGHT / 2;
    this.group.name = '찬양 상영터';
    const wood = new THREE.MeshLambertMaterial({ color: 0x906244 });
    const bronze = new THREE.MeshLambertMaterial({ color: 0xe4b77a });
    const box = (w: number, h: number, d: number, px: number, py: number, pz: number, material: THREE.Material) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
      mesh.position.set(px, py, pz);
      this.group.add(mesh);
      return mesh;
    };

    box(WIDTH + 0.26, HEIGHT + 0.24, 0.18, x, centre, z - 0.10, wood);
    for (const y of [-1, 1]) box(WIDTH + 0.43, 0.09, 0.23, x, centre + y * (HEIGHT / 2 + 0.11), z - 0.08, bronze);
    this.front = new THREE.Mesh(new THREE.PlaneGeometry(WIDTH, HEIGHT), new THREE.MeshBasicMaterial({ map: poster(), toneMapped: false }));
    this.front.position.set(x, centre, z);
    this.group.add(this.front);
    this.projector = new TheaterProjector(this.front);

    const sx = this.signCollider.x;
    const sz = this.signCollider.z;
    const sy = field.surfaceHeight(sx, sz);
    box(0.22, 0.92, 0.22, sx, sy + 0.46, sz - 0.12, wood);
    box(2.18, 0.76, 0.16, sx, sy + 0.86, sz, wood);
    this.sign = new THREE.Mesh(new THREE.PlaneGeometry(2.06, 0.64), new THREE.MeshBasicMaterial({ map: signTexture(), toneMapped: false }));
    this.sign.position.set(sx, sy + 0.86, sz + 0.085);
    this.group.add(this.sign);
  }

  hit(ray: THREE.Raycaster) {
    return ray.intersectObject(this.front, false).length > 0 || ray.intersectObject(this.sign, false).length > 0;
  }

  projection(camera: THREE.Camera, viewport: DOMRectReadOnly) {
    return this.projector.project(camera, viewport);
  }

  /** Actual mesh vertices for the browser test to compare against the iframe's quad. */
  surfaceCorners() {
    const vertices = this.front.geometry.getAttribute('position');
    return [0, 1, 3, 2].map(i => {
      const p = this.front.localToWorld(new THREE.Vector3().fromBufferAttribute(vertices, i));
      return { x: p.x, y: p.y, z: p.z };
    });
  }

  dispose() {
    this.group.removeFromParent();
    const materials = new Set<THREE.Material>();
    this.group.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      object.geometry.dispose();
      materials.add(object.material);
    });
    for (const material of materials) {
      if (material instanceof THREE.MeshBasicMaterial) material.map?.dispose();
      material.dispose();
    }
  }
}
