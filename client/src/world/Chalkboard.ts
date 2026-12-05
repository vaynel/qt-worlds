import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CHALKBOARD } from '../../../shared/chalkboard';
import { UI_FONT } from './labels';

/** A framed slate on two wooden legs, turned towards the plaza basin. */
export class PlazaChalkboard {
  readonly group = new THREE.Group();
  readonly colliders = Array.from({ length: 7 }, (_, i) => ({
    x: CHALKBOARD.x, z: CHALKBOARD.z + (i - 3) * 0.83, r: 0.46,
  }));
  readonly texture: THREE.CanvasTexture;

  constructor(surface: HTMLCanvasElement, ground: number) {
    this.group.name = '오늘의 칠판 방명록';
    this.group.position.set(CHALKBOARD.x, ground, CHALKBOARD.z);
    this.group.rotation.y = Math.PI / 2;
    const pieces: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, color: number) => {
      const geo = new THREE.BoxGeometry(w, h, d).translate(x, y, z);
      const c = new THREE.Color(color);
      const colors = new Float32Array(geo.attributes.position.count * 3);
      for (let i = 0; i < colors.length; i += 3) c.toArray(colors, i);
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      pieces.push(geo);
    };
    const width = CHALKBOARD.faceWidth;
    const height = width * CHALKBOARD.height / CHALKBOARD.width;
    const bottom = 0.69, center = bottom + height / 2;
    box(0, center, 0, width + 0.22, height + 0.22, 0.18, 0x865c43);
    for (const x of [-width * 0.43, width * 0.43]) box(x, 0.42, 0, 0.17, 0.84, 0.18, 0x77503b);
    box(0, bottom - 0.05, 0.11, width + 0.33, 0.09, 0.32, 0xba8d66);
    box(-width * 0.38, bottom + 0.02, 0.18, 0.23, 0.045, 0.06, 0xfff7dc);
    box(width * 0.38, bottom + 0.05, 0.18, 0.30, 0.10, 0.09, 0x475652);
    const frame = new THREE.Mesh(mergeGeometries(pieces), new THREE.MeshLambertMaterial({ vertexColors: true }));
    for (const part of pieces) part.dispose();
    this.group.add(frame);
    this.texture = new THREE.CanvasTexture(surface);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    const face = new THREE.Mesh(new THREE.PlaneGeometry(width, height), new THREE.MeshBasicMaterial({ map: this.texture, toneMapped: false }));
    face.position.set(0, center, 0.095);
    this.group.add(face);
    const label = document.createElement('canvas');
    label.width = 512;
    label.height = 72;
    const ctx = label.getContext('2d')!;
    ctx.fillStyle = '#eee2be';
    ctx.fillRect(0, 0, 512, 72);
    ctx.fillStyle = '#4d4135';
    ctx.font = `600 43px ${UI_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('오늘의 칠판 방명록', 256, 39);
    const signMap = new THREE.CanvasTexture(label);
    signMap.colorSpace = THREE.SRGBColorSpace;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.7, 0.38), new THREE.MeshBasicMaterial({ map: signMap, toneMapped: false }));
    sign.position.set(0, bottom + height + 0.23, 0.095);
    this.group.add(sign);
  }

  dispose() {
    this.group.removeFromParent();
    for (const piece of this.group.children) {
      if (!(piece instanceof THREE.Mesh)) continue;
      piece.geometry.dispose();
      piece.material.map?.dispose();
      piece.material.dispose();
    }
  }
}
