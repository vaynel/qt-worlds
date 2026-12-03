import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CHALKBOARD } from '../../../shared/chalkboard';
import { UI_FONT } from './labels';

/** A framed slate on two wooden legs, turned towards the plaza basin. */
export class PlazaChalkboard {
  readonly group = new THREE.Group();
  readonly colliders = [-1.6, -0.8, 0, 0.8, 1.6].map(offset => ({ x: CHALKBOARD.x, z: CHALKBOARD.z + offset, r: 0.43 }));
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
    box(0, 1.66, 0, 3.96, 2.10, 0.16, 0x865c43);
    for (const x of [-1.70, 1.70]) box(x, 0.56, 0, 0.13, 1.12, 0.15, 0x77503b);
    box(0, 0.68, 0.11, 4.04, 0.09, 0.28, 0xba8d66);
    box(-1.46, 0.75, 0.15, 0.23, 0.045, 0.06, 0xfff7dc);
    box(1.39, 0.78, 0.15, 0.30, 0.10, 0.09, 0x475652);
    const frame = new THREE.Mesh(mergeGeometries(pieces), new THREE.MeshLambertMaterial({ vertexColors: true }));
    for (const part of pieces) part.dispose();
    this.group.add(frame);
    this.texture = new THREE.CanvasTexture(surface);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    const face = new THREE.Mesh(new THREE.PlaneGeometry(3.76, 1.88), new THREE.MeshBasicMaterial({ map: this.texture, toneMapped: false }));
    face.position.set(0, 1.66, 0.085);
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
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.27, 0.32), new THREE.MeshBasicMaterial({ map: signMap, toneMapped: false }));
    sign.position.set(0, 2.83, 0.085);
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
