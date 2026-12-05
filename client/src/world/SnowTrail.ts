import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { SlopeGear } from '../../../shared/protocol';
import { LIBRARY_APICES, SLOPE, SLOPE_COURSES, courseCenter, coursePoint, type SlopeCourse } from '../../../shared/slopeCourses';
import type { Heightfield } from './Heightfield';
import { CELL_SIZE } from './config';
import { UI_FONT } from './labels';

const TIMBER = 0x976447, RUST = 0xb65235, PINE = 0x32695d, CREAM = 0xffeac3;

/** Static timber and painted gear are baked into vertex-coloured geometry. */
class Parts {
  private geometries: THREE.BufferGeometry[] = [];

  box(x: number, y: number, z: number, w: number, h: number, d: number, color: number, pitch = 0, roll = 0) {
    const shape = new THREE.BoxGeometry(w, h, d);
    shape.rotateX(pitch).rotateZ(roll).translate(x, y, z);
    const rgb = new THREE.Color(color);
    const colours = new Float32Array(shape.attributes.position.count * 3);
    for (let i = 0; i < colours.length; i += 3) rgb.toArray(colours, i);
    shape.setAttribute('color', new THREE.BufferAttribute(colours, 3));
    this.geometries.push(shape);
  }

  bake() {
    const merged = mergeGeometries(this.geometries)!;
    for (const g of this.geometries) g.dispose();
    this.geometries = [];
    return merged;
  }
}

const gearGeometries = new Map<SlopeGear, THREE.BufferGeometry>();
const paint = new THREE.MeshLambertMaterial({ vertexColors: true });
const lanternGlass = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
const STONE = 0xa7947c, SNOW = 0xe8efe9, BLUE = 0x45577c;

export function slopeEquipment(gear: SlopeGear) {
  let geometry = gearGeometries.get(gear);
  if (!geometry) {
    const p = new Parts();
    if (gear === 'sled') {
      for (const x of [-.36, .36]) {
        p.box(x, .09, -.4, .11, .13, 2.35, PINE);
        p.box(x, .18, .88, .11, .13, .44, PINE, -.5);
        for (const z of [-1.06, .35]) p.box(x, .23, z, .1, .23, .15, TIMBER);
      }
      for (const x of [-.32, -.11, .11, .32]) p.box(x, .38, -.38, .18, .1, 1.98, TIMBER);
      for (const z of [-1.16, .38]) p.box(0, .32, z, .88, .09, .12, RUST);
    } else {
      const skis = gear === 'skis';
      for (const x of skis ? [-.23, .23] : [0]) {
        const w = skis ? .14 : .48;
        const colour = skis ? PINE : RUST;
        p.box(x, .075, 0, w, .075, 1.53, colour);
        for (const side of [-1, 1]) {
          p.box(x, .12, side * .86, w * .94, .075, .26, colour, -.38 * side);
          p.box(x, .12, side * .56, w, .018, .12, CREAM);
        }
      }
      if (skis) for (const x of [-.45, .45]) {
        p.box(x, .49, -.21, .04, .95, .04, TIMBER, .3);
        p.box(x, .115, -.33, .13, .025, .13, RUST);
      }
    }
    geometry = p.bake();
    gearGeometries.set(gear, geometry);
  }
  const mesh = new THREE.Mesh(geometry, paint);
  mesh.name = 'slope-gear-' + gear;
  return mesh;
}

function sign(text: string, width: number) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 144;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#285e53';
  ctx.fillRect(0, 0, 512, 144);
  ctx.strokeStyle = '#f1d6a1';
  ctx.lineWidth = 4;
  ctx.strokeRect(7, 7, 498, 130);
  ctx.font = '700 58px ' + UI_FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff6e3';
  ctx.fillText(text, 256, 76, 472);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.MeshBasicMaterial({ map: texture, toneMapped: false });
  return new THREE.Mesh(new THREE.PlaneGeometry(width, width * 144 / 512), material);
}

/** Dye follows the same cross-section the server tests for a course exit. */
function courseMarkings(field: Heightfield, c: SlopeCourse) {
  const xyz: number[] = [], indices: number[] = [];
  const { length, width } = c;
  const rows = Math.ceil(length / CELL_SIZE);
  const row = (left: number, right: number, along: number, connect: boolean) => {
    const i = xyz.length / 3;
    for (const across of [left, right]) {
      const { x, z } = coursePoint(c, along, across);
      xyz.push(x, field.surfaceHeight(x, z) + .025, z);
    }
    if (connect) indices.push(i - 2, i, i - 1, i - 1, i, i + 1);
  };
  for (const side of [-1, 1]) {
    for (let i = 0; i <= rows; i++) {
      const along = length * i / rows;
      const edge = courseCenter(c, along) + side * width;
      row(edge - .12, edge + .12, along, i > 0);
    }
  }
  // A single crossing on the snow marks the entrance to the flat runout.
  row(-width, width, length - .14, false);
  row(-width, width, length + .14, true);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const ink = c.id === 'bethlehem' ? 0x9d7657 : c.id === 'library' ? BLUE : 0x547e89;
  const mesh = new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ color: ink, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
  mesh.name = 'slope-boundaries';
  return mesh;
}

/** Stone bollards keep the wide village run open to the view. Every third pair carries a lantern. */
function villageMarker(parts: Parts, glass: Parts, x: number, y: number, z: number, lit: boolean) {
  parts.box(x, y + .21, z, .66, .46, .58, STONE);
  parts.box(x, y + .49, z, .5, .20, .46, STONE);
  parts.box(x, y + .61, z, .54, .07, .50, SNOW);
  if (!lit) return;
  parts.box(x, y + 1.08, z, .14, 1.0, .14, TIMBER);
  parts.box(x, y + 1.59, z, .46, .09, .46, RUST);
  glass.box(x, y + 1.85, z, .31, .45, .31, 0xffcf83);
  parts.box(x, y + 2.11, z, .48, .09, .48, RUST);
  parts.box(x, y + 2.20, z, .31, .10, .31, SNOW);
}

/** Two sloping book covers meet over the opening. All uprights sit beyond the marked snow. */
function libraryArch(parts: Parts, field: Heightfield, c: SlopeCourse, along: number) {
  const center = coursePoint(c, along);
  const span = c.width + .7;
  const ground = field.surfaceHeight(center.x, center.z);
  const spine = ground + 4.3, rise = .64, angle = Math.atan2(rise, span);
  const cover = Math.hypot(span, rise);
  for (const side of [-1, 1]) {
    const postX = center.x + side * span;
    const base = field.surfaceHeight(postX, center.z);
    const top = spine + rise;
    parts.box(postX, (base + top) / 2, center.z, .29, top - base, .36, TIMBER);
    parts.box(postX, base + .44, center.z, .39, .85, .43, BLUE);
    const mid = center.x + side * span / 2;
    parts.box(mid, spine + rise / 2, center.z, cover, .24, .85, BLUE, 0, side * angle);
    parts.box(mid, spine + rise / 2 + .17, center.z, cover - .08, .14, .73, CREAM, 0, side * angle);
  }
}

export class SnowTrail {
  readonly group = new THREE.Group();
  private readonly signs: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>[] = [];
  private readonly fixtures: THREE.BufferGeometry[] = [];
  private readonly markings: ReturnType<typeof courseMarkings>[] = [];

  constructor(field: Heightfield) {
    this.group.name = '겨울 슬로프';
    const p = new Parts();
    const { start } = SLOPE;
    // An open-sided timber shelter and striped pennants mark the crest from the plaza.
    const roofX = start.x + 5, roofZ = start.z - 1, y = field.surfaceHeight(roofX, roofZ);
    for (const dx of [-1.35, 1.35]) for (const dz of [-.85, .85])
      p.box(roofX + dx, y + 1.2, roofZ + dz, .16, 2.4, .16, TIMBER);
    for (const side of [-1, 1]) {
      p.box(roofX, y + 2.65, roofZ + side * .62, 3.5, .16, 1.5, PINE, .30 * side);
      p.box(roofX, y + 2.77, roofZ + side * .62, 3.6, .1, 1.54, 0xeaf1ed, .30 * side);
    }
    p.box(roofX, y + .65, roofZ + .63, 2.8, .14, .42, TIMBER);
    for (const [i, gear] of (['skis','board','sled'] as const).entries()) {
      const item = slopeEquipment(gear);
      item.scale.setScalar(.74);
      item.rotation.x = gear === 'sled' ? 0 : -1.25;
      item.position.set(roofX - 1.1 + i * .98, y + (gear === 'sled' ? .03 : .72), roofZ);
      this.group.add(item);
    }
    const postSign = (label: string, x: number, z: number, yaw: number, w: number, timber = p) => {
      const h = field.surfaceHeight(x, z);
      timber.box(x, h + .8, z, .18, 1.6, .18, TIMBER);
      const face = sign(label, w);
      face.position.set(x + .11 * Math.sin(yaw), h + 1.55, z + .11 * Math.cos(yaw));
      face.rotation.y = yaw;
      this.signs.push(face);
      this.group.add(face);
    };
    // From the plaza the trail turns to the visitor's right (world west).
    postSign('겨울 슬로프 ↗', 8, 12, Math.atan2(-8, -12), 2.75);
    postSign('↶ 슬로프 출발대', 3, 64, Math.atan2(-9, -7), 2.8);
    // Painted wayposts remain legible when winter weather covers the dirt path.
    for (const [x, z] of [[-5.5, 24], [-12, 40], [-9, 56], [7.8, 52], [11.2, 42]]) {
      const ground = field.surfaceHeight(x, z);
      p.box(x, ground + .51, z, .17, 1.02, .17, TIMBER);
      p.box(x, ground + .92, z, .18, .19, .18, PINE);
      p.box(x, ground + .78, z, .18, .07, .18, CREAM);
    }
    postSign('겨울 슬로프', start.x - 4.6, start.z - 1.7, Math.PI, 3.3);
    for (const c of Object.values(SLOPE_COURSES)) {
      const parts = c.id === 'winter' ? p : new Parts();
      const glass = c.id === 'bethlehem' ? new Parts() : null;
      const markings = courseMarkings(field, c);
      this.markings.push(markings);
      this.group.add(markings);
      if (c.id !== 'winter') {
        // The lift sets riders at this gate, already facing downhill.
        const gate = coursePoint(c, 2, -c.width - 1.5);
        postSign(c.name + ' 코스', gate.x, gate.z, c.yaw + Math.PI, 3.1, parts);
      }
      const finish = coursePoint(c, c.length + 1.8, c.id === 'winter' ? c.width - 1.4 : c.width + 1.4);
      const label = c.id === 'winter' ? '출발대로' : c.id === 'bethlehem' ? '마을 광장 ↗' : '도서관 입구 ↖';
      postSign(label, finish.x, finish.z, c.yaw + Math.PI, 2.9, parts);
      if (c.id === 'library') {
        for (const [t] of LIBRARY_APICES.slice(1, -1)) libraryArch(parts, field, c, c.length * t);
      }
      const count = Math.ceil(c.length / (c.id === 'bethlehem' ? 10 : 9));
      for (let i = 0; i <= count; i++) {
        const along = c.length * i / count;
        for (const side of [-1, 1]) {
          const across = courseCenter(c, along) + side * c.width;
          const { x, z } = coursePoint(c, along, across);
          const cloth = coursePoint(c, along, across + side * .29);
          const ground = field.surfaceHeight(x, z);
          if (glass) {
            villageMarker(parts, glass, x, ground, z, i % 3 === 0);
            continue;
          }
          if (c.id === 'library') {
            parts.box(x, ground + .95, z, .095, 1.9, .095, TIMBER);
            parts.box(cloth.x, ground + 1.38, cloth.z, .54, .83, .06, side > 0 ? BLUE : RUST);
            parts.box(cloth.x, ground + 1.65, cloth.z, .56, .09, .065, CREAM);
            continue;
          }
          parts.box(x, ground + .72, z, .095, 1.44, .095, TIMBER);
          parts.box(cloth.x, ground + 1.21, cloth.z, .54, .35, .055, i % 2 ? PINE : RUST);
          parts.box(cloth.x, ground + 1.27, cloth.z, .56, .06, .06, CREAM);
        }
      }
      // Keep distant trailheads independently frustum-cullable.
      const geometry = parts.bake();
      this.fixtures.push(geometry);
      this.group.add(new THREE.Mesh(geometry, paint));
      if (glass) {
        const panes = glass.bake();
        this.fixtures.push(panes);
        this.group.add(new THREE.Mesh(panes, lanternGlass));
      }
    }
  }

  dispose() {
    for (const g of this.fixtures) g.dispose();
    for (const m of this.markings) { m.geometry.dispose(); m.material.dispose(); }
    for (const mesh of this.signs) {
      mesh.geometry.dispose(); mesh.material.map?.dispose(); mesh.material.dispose();
    }
    this.group.removeFromParent();
  }
}
