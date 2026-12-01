import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CAMPFIRE, LANTERN_HILL, LOG_RING_RADIUS, PLAZA as PLAZA_CENTRE } from '../../../shared/protocol';
import type { GraphicsQuality } from '../game/graphics';
import { adventLabel, type AdventInfo } from './advent';
import type { CircleCollider } from './ChunkManager';
import { LANDMARKS, PALETTE, type LandmarkId } from './config';
import type { Heightfield } from './Heightfield';
import { createLabelSprite, disposeSprite } from './labels';
import { patchSurface } from './surface';

const plaza = LANDMARKS.find((l) => l.id === 'plaza')!;
const campfire = LANDMARKS.find((l) => l.id === 'campfire')!;
/** Plaza stone tops (Landmarks.buildPlaza): the outer ring and the inner disc. */
const PLAZA_RING_TOP = plaza.height + 0.05;
const PLAZA_DISC_TOP = plaza.height + 0.09;
/** Same spot as the signpost in Landmarks.buildPlaza. */
const SIGNPOST = { x: plaza.x + 3.2, z: plaza.z + 3.2, top: plaza.height + 2.6 };

const polar = (deg: number, r: number) => ({ x: PLAZA_CENTRE.x + Math.cos((deg * Math.PI) / 180) * r, z: PLAZA_CENTRE.z + Math.sin((deg * Math.PI) / 180) * r });
/**
 * The plaza tree: north-east, between the lantern-hill and campfire paths, behind
 * the north-east bench and inside the lamp ring (seen from the spawn point over the basin).
 */
export const XMAS_TREE = { ...polar(-55, 8.6), r: 1.7 };
/** The Advent wreath: beside the basin toward the spawn side, clear of the basin, benches, signpost and the walk in. */
export const XMAS_WREATH = { ...polar(68, 3.35), r: 0.72 };

/**
 * Star of Bethlehem: a fixed direction in the south-east sky, 15° up (low enough to find with a small tilt of the camera) (east = +x,
 * south = +z), away from where the evening moon rises in the east.
 */
const STAR_AZ = (125 * Math.PI) / 180;
const STAR_EL = (15 * Math.PI) / 180;
const STAR_DIR = new THREE.Vector3(Math.sin(STAR_AZ) * Math.cos(STAR_EL), Math.sin(STAR_EL), -Math.cos(STAR_AZ) * Math.cos(STAR_EL)).normalize();

/** Path lights: which side of each path (+1 left of plaza→landmark, -1 right) and where they stop short of the landmark. */
const PATHS: { id: LandmarkId; side: number; end: number }[] = [
  { id: 'prayerGarden', side: 1, end: 12 },
  { id: 'campfire', side: -1, end: 9 },
  // The existing lamp posts stand on the +x side; the string runs on the other one.
  { id: 'lanternHill', side: 1, end: 15.5 },
  { id: 'closet', side: -1, end: 8 },
  { id: 'library', side: 1, end: 8.5 },
];
const PATH_START = 13.4;
const PATH_OFFSET = 2.6;
const POST_H = 1.85;
const POST_GAP = 6.5;
const BULB_GAP = 0.85;
const HILL_RING_R = 14.5;

const WARM = [0xffd9a0, 0xffe7c2, 0xffc983, 0xffdcae];
const TREE_LIGHTS = [0xfff0d0, 0xffd38a, 0xffe2b0, 0xff9f80, 0xfff0d0, 0xc9e6a8];

type Kind = 0 | 1; // 0 string lights (paths, campfire, signpost), 1 tree lights
interface Bulb {
  x: number;
  y: number;
  z: number;
  color: number;
  kind: Kind;
  /** Quality tier: 0 always, 1 normal and sharp, 2 sharp only. */
  tier: number;
  /** Counted as a path bulb (debug). */
  path: boolean;
  scale: number;
}

/** Non-indexed, uv-less, vertex-coloured copy (so everything merges into one mesh). */
export function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const out = g.index ? g.toNonIndexed() : g.clone();
  g.dispose();
  out.deleteAttribute('uv');
  if (!out.getAttribute('normal')) out.computeVertexNormals();
  const n = out.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return out;
}

export function glowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,255,255,0.45)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** A soft core with a long cross-shaped glint (and faint diagonals) for the Star of Bethlehem. */
function starTexture(): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  const m = S / 2;
  const core = g.createRadialGradient(m, m, 0, m, m, S * 0.16);
  core.addColorStop(0, 'rgba(255,255,255,1)');
  core.addColorStop(0.2, 'rgba(255,246,222,0.8)');
  core.addColorStop(1, 'rgba(255,230,180,0)');
  g.fillStyle = core;
  g.fillRect(0, 0, S, S);
  g.globalCompositeOperation = 'lighter';
  const ray = (angle: number, len: number, width: number, alpha: number) => {
    g.save();
    g.translate(m, m);
    g.rotate(angle);
    const lg = g.createLinearGradient(-len, 0, len, 0);
    lg.addColorStop(0, 'rgba(255,240,210,0)');
    lg.addColorStop(0.5, `rgba(255,250,235,${alpha})`);
    lg.addColorStop(1, 'rgba(255,240,210,0)');
    g.fillStyle = lg;
    g.beginPath();
    g.moveTo(-len, 0);
    g.lineTo(0, -width);
    g.lineTo(len, 0);
    g.lineTo(0, width);
    g.closePath();
    g.fill();
    g.restore();
  };
  ray(0, m * 0.98, 3.2, 0.95);
  ray(Math.PI / 2, m * 0.98, 3.2, 0.95);
  ray(Math.PI / 4, m * 0.42, 2, 0.45);
  ray(-Math.PI / 4, m * 0.42, 2, 0.45);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const BULB_VERT_HEAD = /* glsl */ `
#include <common>
attribute float aPhase;
attribute float aKind;
uniform float uTime;
varying float vTw;
`;
const BULB_VERT_BODY = /* glsl */ `
#include <begin_vertex>
{
  float ph = aPhase * 6.2831;
  // Strings: a slow warm shimmer. Tree: a soft twinkle, each light on its own beat.
  float s = 0.84 + 0.16 * sin(uTime * 0.75 + ph);
  float t = 0.55 + 0.45 * pow(0.5 + 0.5 * sin(uTime * (1.1 + aPhase * 0.9) + ph), 2.0);
  vTw = mix(s, t, aKind);
}
`;
const BULB_FRAG_HEAD = /* glsl */ `
#include <common>
uniform float uLevel;
varying float vTw;
`;
const BULB_FRAG_BODY = /* glsl */ `
#include <color_fragment>
diffuseColor.rgb *= uLevel * vTw;
`;

const QUALITY_TIERS: Record<GraphicsQuality, number> = { saver: 0, normal: 1, sharp: 2 };
const smoothstep = (x: number, a: number, b: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface ChristmasFrame {
  dt: number;
  elapsed: number;
  /** 0 day .. 1 night. */
  night: number;
  /** Smoothed weather look: cloud cover 0..1 and fog far distance (m). */
  cloud: number;
  fogFar: number;
  camera: THREE.Camera;
  /** Where the player is (the wreath label shows when near). */
  focus: THREE.Vector3 | null;
  reducedMotion: boolean;
  covered: boolean;
  quality: GraphicsQuality;
}

/**
 * 대림절과 성탄 (Advent to Epiphany): the plaza tree with ornaments, instanced
 * twinkle lights and a star topper; the Advent wreath beside the basin (lit
 * candles = weeks of Advent); warm string lights on low posts along the paths
 * to every landmark, around the lantern hill and the campfire, and up the
 * signpost; and the Star of Bethlehem in the south-east night sky.
 *
 * Draw calls: one merged vertex-coloured mesh for everything static (tree,
 * gifts, wreath, posts), one instanced mesh for every bulb plus one Points for
 * their glow, one line set for the wires, the wreath flames and glow, the two
 * stars and their glow, and the wreath label. No point lights. Bulb counts
 * follow ⚙ 🎨 화면 quality (every third bulb on 절약, two in three on 보통).
 */
export class ChristmasDecor {
  readonly group = new THREE.Group();
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];
  private readonly bulbs: THREE.InstancedMesh;
  private readonly bulbUniforms = { uTime: { value: 0 }, uLevel: { value: 1 } };
  private readonly glow: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  /** Bulbs drawn per quality tier (prefix counts; instances are sorted by tier). */
  private readonly tierEnd = [0, 0, 0];
  private readonly pathByTier = [0, 0, 0];
  private readonly treeByTier = [0, 0, 0];
  private readonly flames: THREE.InstancedMesh;
  /** The merged static mesh's material (a faint warm lift at night, as if lit by the bulbs). */
  private readonly staticMat: THREE.MeshLambertMaterial;
  private readonly flameSpots: THREE.Vector3[] = [];
  private readonly flameGlow: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private readonly topper: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly topperGlow: THREE.Sprite;
  private readonly signStar: THREE.Mesh;
  private readonly sky: THREE.Sprite;
  private label: THREE.Sprite | null = null;
  private labelText = '';
  private readonly colliderList: CircleCollider[];
  private info: AdventInfo | null = null;
  private time = 0;
  private tier = 2;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();
  private readonly topperColor = new THREE.Color();
  private readonly topperSoft = new THREE.Color(0xc9a65a);
  private readonly topperBright = new THREE.Color(0xfff0b8);
  /** Debug snapshot (no allocation per frame). */
  private stats = { star: 0, level: 0, glow: 0, labelShown: false };

  constructor(
    private readonly field: Heightfield,
    private readonly colliders: CircleCollider[],
  ) {
    this.group.name = 'christmas';
    this.group.visible = false;
    this.colliderList = [
      { x: XMAS_TREE.x, z: XMAS_TREE.z, r: XMAS_TREE.r },
      { x: XMAS_WREATH.x, z: XMAS_WREATH.z, r: XMAS_WREATH.r },
    ];

    const statics: THREE.BufferGeometry[] = [];
    const lines: number[] = [];
    const bulbs: Bulb[] = [];
    this.buildTree(statics, bulbs);
    const candleTops = this.buildWreath(statics);
    this.buildStrings(statics, bulbs, lines);

    // Everything static: one merged, vertex-coloured, weather-aware mesh.
    const staticGeo = this.keep(mergeGeometries(statics)!);
    for (const g of statics) g.dispose();
    const staticMat = this.mat(patchSurface(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }), 'solid'));
    this.staticMat = staticMat;
    const staticMesh = new THREE.Mesh(staticGeo, staticMat);
    staticMesh.castShadow = true;
    staticMesh.receiveShadow = true;
    this.group.add(staticMesh);

    // Wires between the posts: one thin line set.
    const wireGeo = this.keep(new THREE.BufferGeometry());
    wireGeo.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
    this.group.add(new THREE.LineSegments(wireGeo, this.mat(new THREE.LineBasicMaterial({ color: 0x3b3029, transparent: true, opacity: 0.7 }))));

    // Bulbs: sorted by quality tier so a prefix of the instances is the saver/normal set.
    bulbs.sort((a, b) => a.tier - b.tier);
    const bulbGeo = this.keep(new THREE.SphereGeometry(0.07, 6, 4));
    const phase = new Float32Array(bulbs.length);
    const kind = new Float32Array(bulbs.length);
    bulbs.forEach((b, i) => {
      phase[i] = (Math.sin(i * 12.9898 + b.x * 0.37) * 43758.5453) % 1;
      if (phase[i] < 0) phase[i] += 1;
      kind[i] = b.kind;
    });
    bulbGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phase, 1));
    bulbGeo.setAttribute('aKind', new THREE.InstancedBufferAttribute(kind, 1));
    const bulbMat = this.mat(new THREE.MeshBasicMaterial({ color: 0xffffff }));
    bulbMat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.bulbUniforms);
      shader.vertexShader = shader.vertexShader.replace('#include <common>', BULB_VERT_HEAD).replace('#include <begin_vertex>', BULB_VERT_BODY);
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', BULB_FRAG_HEAD).replace('#include <color_fragment>', BULB_FRAG_BODY);
    };
    bulbMat.customProgramCacheKey = () => 'xmas-bulbs';
    this.bulbs = new THREE.InstancedMesh(bulbGeo, bulbMat, bulbs.length);
    const c = new THREE.Color();
    const glowPos = new Float32Array(bulbs.length * 3);
    const glowCol = new Float32Array(bulbs.length * 3);
    bulbs.forEach((b, i) => {
      this.bulbs.setMatrixAt(i, this.m.makeScale(b.scale, b.scale, b.scale).setPosition(b.x, b.y, b.z));
      c.setHex(b.color);
      this.bulbs.setColorAt(i, c);
      glowPos.set([b.x, b.y, b.z], i * 3);
      glowCol.set([c.r, c.g * 0.92, c.b * 0.8], i * 3);
      for (let t = b.tier; t < 3; t++) {
        this.tierEnd[t]++;
        if (b.path) this.pathByTier[t]++;
        if (b.kind === 1) this.treeByTier[t]++;
      }
    });
    this.bulbs.computeBoundingSphere();
    this.bulbs.frustumCulled = false;
    this.group.add(this.bulbs);

    const glowTex = glowTexture();
    this.textures.push(glowTex);
    const glowGeo = this.keep(new THREE.BufferGeometry());
    glowGeo.setAttribute('position', new THREE.BufferAttribute(glowPos, 3));
    glowGeo.setAttribute('color', new THREE.BufferAttribute(glowCol, 3));
    this.glow = new THREE.Points(
      glowGeo,
      this.mat(new THREE.PointsMaterial({ size: 0.5, map: glowTex, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, opacity: 0 })),
    );
    this.glow.frustumCulled = false;
    this.group.add(this.glow);

    // Wreath flames (instanced so each flickers on its own) and their glow.
    const flameGeo = this.keep(new THREE.ConeGeometry(0.035, 0.12, 5).translate(0, 0.06, 0));
    this.flames = new THREE.InstancedMesh(flameGeo, this.mat(new THREE.MeshBasicMaterial({ color: 0xffc56a })), candleTops.length);
    this.flames.frustumCulled = false;
    for (const p of candleTops) this.flameSpots.push(p);
    const fpos = new Float32Array(candleTops.length * 3);
    candleTops.forEach((p, i) => fpos.set([p.x, p.y + 0.07, p.z], i * 3));
    const fGeo = this.keep(new THREE.BufferGeometry());
    fGeo.setAttribute('position', new THREE.BufferAttribute(fpos, 3));
    this.flameGlow = new THREE.Points(
      fGeo,
      this.mat(new THREE.PointsMaterial({ size: 0.55, map: glowTex, color: 0xffb35a, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })),
    );
    this.flameGlow.frustumCulled = false;
    this.group.add(this.flames, this.flameGlow);

    // Tree star topper and its glow.
    const tip = this.treeTop;
    this.topper = new THREE.Mesh(this.keep(this.starGeo(0.42, 0.17, 0.1)), this.mat(new THREE.MeshBasicMaterial({ color: 0xc9a65a })) as THREE.MeshBasicMaterial);
    this.topper.position.set(XMAS_TREE.x, tip + 0.36, XMAS_TREE.z);
    const sMat = this.mat(new THREE.SpriteMaterial({ map: glowTex, color: 0xffe2a0, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })) as THREE.SpriteMaterial;
    this.topperGlow = new THREE.Sprite(sMat);
    this.topperGlow.position.copy(this.topper.position);
    this.group.add(this.topper, this.topperGlow);

    // Signpost star (the old Christmas window's, kept).
    this.signStar = new THREE.Mesh(this.keep(this.starGeo(0.4, 0.17, 0.08)), this.mat(new THREE.MeshBasicMaterial({ color: 0xffd98a })));
    this.signStar.position.set(SIGNPOST.x, SIGNPOST.top + 0.45, SIGNPOST.z);
    this.group.add(this.signStar);

    // Star of Bethlehem: a billboard on the sky dome, drawn just after the sky and the stars.
    const skyTex = starTexture();
    this.textures.push(skyTex);
    this.sky = new THREE.Sprite(this.mat(new THREE.SpriteMaterial({ map: skyTex, color: 0xfff1d0, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, toneMapped: false })) as THREE.SpriteMaterial);
    this.sky.renderOrder = -8;
    this.sky.frustumCulled = false;
    this.sky.visible = false;
    this.group.add(this.sky);
  }

  private keep<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private mat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  private starGeo(outer: number, inner: number, depth: number) {
    const shape = new THREE.Shape();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? outer : inner;
      const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
      if (i === 0) shape.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      else shape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    return new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false }).translate(0, 0, -depth / 2);
  }

  // Tree tiers: [base radius, height, bottom y above the ground].
  private readonly tiers: [number, number, number][] = [
    [2.05, 2.3, 0.85],
    [1.65, 2.0, 2.0],
    [1.2, 1.75, 3.05],
    [0.75, 1.35, 4.0],
  ];

  private get treeTop() {
    const t = this.tiers[this.tiers.length - 1];
    return PLAZA_RING_TOP + t[2] + t[1];
  }

  /** A low-poly fir in a wooden tub, ornaments, a spiral of twinkle lights and gifts at its foot. */
  private buildTree(out: THREE.BufferGeometry[], bulbs: Bulb[]) {
    const { x, z } = XMAS_TREE;
    const y = PLAZA_RING_TOP;
    out.push(paint(new THREE.CylinderGeometry(0.78, 0.66, 0.6, 8).translate(x, y + 0.3, z), 0x8a5a3b));
    out.push(paint(new THREE.CylinderGeometry(0.8, 0.8, 0.08, 8).translate(x, y + 0.5, z), 0x6b4530));
    out.push(paint(new THREE.CylinderGeometry(0.8, 0.8, 0.08, 8).translate(x, y + 0.16, z), 0x6b4530));
    out.push(paint(new THREE.CylinderGeometry(0.16, 0.22, 1.0, 6).translate(x, y + 0.9, z), PALETTE.trunk));
    const greens = [0x2e6343, 0x356d4a, 0x3b7650, 0x417d55];
    this.tiers.forEach(([r, h, b], i) => {
      out.push(paint(new THREE.ConeGeometry(r, h, 9, 1).rotateY(i * 0.35).translate(x, y + b + h / 2, z), greens[i]));
    });
    // Surface point of a tier at height fraction f (0 bottom .. 1 tip), angle a, pushed out by `out`.
    const at = (tier: number, f: number, a: number, push: number) => {
      const [r, h, b] = this.tiers[tier];
      const rr = r * (1 - f) + push;
      return { x: x + Math.cos(a) * rr, y: y + b + h * f, z: z + Math.sin(a) * rr };
    };

    // Ornaments: a few per tier on the lower rim of each tier.
    const balls = [0xa8352e, 0xd2a043, 0xeee3cc, 0xa8352e, 0xd2a043, 0x7e2c36];
    let k = 0;
    this.tiers.forEach((_t, i) => {
      const n = [9, 7, 5, 3][i];
      for (let j = 0; j < n; j++) {
        const a = (j / n) * Math.PI * 2 + i * 0.9;
        const p = at(i, 0.12 + (j % 2) * 0.1, a, 0.02);
        const rad = i === 3 ? 0.08 : 0.11;
        out.push(paint(new THREE.IcosahedronGeometry(rad, 0).translate(p.x, p.y - 0.09, p.z), balls[k++ % balls.length]));
      }
    });

    // Twinkle lights: a garland spiralling round each tier.
    let idx = 0;
    this.tiers.forEach(([r], i) => {
      const n = Math.round(r * 13);
      for (let j = 0; j < n; j++) {
        const u = j / n;
        const a = u * Math.PI * 2 * 1.35 + i * 1.7;
        const p = at(i, 0.18 + u * 0.5, a, 0.05);
        bulbs.push({ ...p, color: TREE_LIGHTS[idx % TREE_LIGHTS.length], kind: 1, tier: idx % 3, path: false, scale: 0.75 });
        idx++;
      }
    });

    // Gifts at the foot, inside the collider ring.
    const gifts: [number, number, number, number, number][] = [
      // angle, size, height, box, ribbon
      [0.3, 0.5, 0.42, 0xa8352e, 0xeee3cc],
      [1.25, 0.38, 0.34, 0xeee3cc, 0xa8352e],
      [2.3, 0.46, 0.3, 0x356d4a, 0xd2a043],
      [3.5, 0.34, 0.4, 0xd2a043, 0x7e2c36],
      [4.6, 0.44, 0.36, 0x7e2c36, 0xd2a043],
    ];
    for (const [a, s, h, box, ribbon] of gifts) {
      const gx = x + Math.cos(a) * 1.2;
      const gz = z + Math.sin(a) * 1.2;
      const rot = a * 1.7;
      const place = (g: THREE.BufferGeometry, col: number) => out.push(paint(g.rotateY(rot).translate(gx, y + h / 2, gz), col));
      place(new THREE.BoxGeometry(s, h, s), box);
      place(new THREE.BoxGeometry(s + 0.02, h + 0.02, 0.07), ribbon);
      place(new THREE.BoxGeometry(0.07, h + 0.02, s + 0.02), ribbon);
    }
  }

  /** Low stone pedestal, an evergreen ring with berries, 3 purple + 1 pink candle and the white Christ candle. Returns the wick spots in lighting order. */
  private buildWreath(out: THREE.BufferGeometry[]): THREE.Vector3[] {
    const { x, z } = XMAS_WREATH;
    const y = PLAZA_DISC_TOP;
    out.push(paint(new THREE.CylinderGeometry(0.6, 0.7, 0.4, 10).translate(x, y + 0.2, z), PALETTE.stoneDark));
    out.push(paint(new THREE.CylinderGeometry(0.66, 0.66, 0.06, 10).translate(x, y + 0.43, z), PALETTE.stone));
    const top = y + 0.46;
    const R = 0.42;
    const greens = [0x2e6343, 0x3b7650, 0x356d4a];
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const s = 0.13 + (i % 3) * 0.02;
      out.push(paint(new THREE.IcosahedronGeometry(s, 0).rotateY(i).translate(x + Math.cos(a) * R, top + 0.07, z + Math.sin(a) * R), greens[i % 3]));
    }
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + 0.25;
      out.push(paint(new THREE.IcosahedronGeometry(0.045, 0).translate(x + Math.cos(a) * (R + 0.12), top + 0.13, z + Math.sin(a) * (R + 0.12)), 0xb0302b));
    }
    // Lighting order: weeks 1, 2 purple, week 3 pink (Gaudete), week 4 purple, then the Christ candle.
    const colors = [0x6a4c96, 0x6a4c96, 0xe2a0b8, 0x6a4c96];
    const wicks: THREE.Vector3[] = [];
    const h = 0.36;
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + (i / 4) * Math.PI * 2;
      const cx = x + Math.cos(a) * R;
      const cz = z + Math.sin(a) * R;
      out.push(paint(new THREE.CylinderGeometry(0.05, 0.055, h, 7).translate(cx, top + 0.08 + h / 2, cz), colors[i]));
      wicks.push(new THREE.Vector3(cx, top + 0.08 + h, cz));
    }
    const ch = 0.52;
    out.push(paint(new THREE.CylinderGeometry(0.075, 0.08, ch, 8).translate(x, top + ch / 2, z), 0xf7f2e6));
    wicks.push(new THREE.Vector3(x, top + ch, z));
    return wicks;
  }

  /** One sagging string between two post tops; bulbs every ~BULB_GAP, every third in the saver set. */
  private string(a: THREE.Vector3, b: THREE.Vector3, bulbs: Bulb[], lines: number[], path: boolean, sagK = 0.055) {
    const len = a.distanceTo(b);
    const n = Math.max(2, Math.round(len / BULB_GAP));
    const sag = Math.min(0.55, len * sagK);
    let px = a.x;
    let py = a.y;
    let pz = a.z;
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t - Math.sin(t * Math.PI) * sag;
      const z = a.z + (b.z - a.z) * t;
      if (k > 0) lines.push(px, py, pz, x, y, z);
      px = x;
      py = y;
      pz = z;
      if (k > 0 && k < n) bulbs.push({ x, y: y - 0.06, z, color: WARM[(k * 7 + bulbs.length) % WARM.length], kind: 0, tier: k % 3, path, scale: 1 });
    }
  }

  private post(x: number, z: number, out: THREE.BufferGeometry[], h = POST_H): THREE.Vector3 {
    const y = this.field.surfaceHeight(x, z);
    out.push(paint(new THREE.CylinderGeometry(0.045, 0.065, h, 5).translate(x, y + h / 2 - 0.05, z), PALETTE.woodDark));
    out.push(paint(new THREE.ConeGeometry(0.075, 0.1, 5).translate(x, y + h, z), PALETTE.woodDark));
    return new THREE.Vector3(x, y + h - 0.06, z);
  }

  /** Posts and strings along the paths, around the lantern hill and the campfire, and the signpost spiral. No colliders. */
  private buildStrings(out: THREE.BufferGeometry[], bulbs: Bulb[], lines: number[]) {
    for (const p of PATHS) {
      const l = LANDMARKS.find((m) => m.id === p.id)!;
      const dx = l.x - plaza.x;
      const dz = l.z - plaza.z;
      const len = Math.hypot(dx, dz);
      const fx = dx / len;
      const fz = dz / len;
      const nx = fz * p.side;
      const nz = -fx * p.side;
      const run = len - p.end - PATH_START;
      const posts = Math.max(1, Math.round(run / POST_GAP));
      let prev: THREE.Vector3 | null = null;
      for (let i = 0; i <= posts; i++) {
        const s = PATH_START + (run * i) / posts;
        const top = this.post(plaza.x + fx * s + nx * PATH_OFFSET, plaza.z + fz * s + nz * PATH_OFFSET, out);
        if (prev) this.string(prev, top, bulbs, lines, true);
        prev = top;
      }
    }

    // Around the lantern hill: an arc outside the lantern rings, open where the path arrives (+z).
    const gap = Math.atan2(plaza.z - LANTERN_HILL.z, plaza.x - LANTERN_HILL.x);
    const a0 = gap + 0.42;
    const arc = Math.PI * 2 - 0.84;
    const ringPosts = Math.round((arc * HILL_RING_R) / POST_GAP);
    let prev: THREE.Vector3 | null = null;
    for (let i = 0; i <= ringPosts; i++) {
      const a = a0 + (arc * i) / ringPosts;
      const top = this.post(LANTERN_HILL.x + Math.cos(a) * HILL_RING_R, LANTERN_HILL.z + Math.sin(a) * HILL_RING_R, out);
      if (prev) this.string(prev, top, bulbs, lines, true);
      prev = top;
    }

    // Around the campfire (the old Christmas window's ring of six posts).
    const postR = LOG_RING_RADIUS + 1.7;
    const ring: THREE.Vector3[] = [];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.26;
      const x = CAMPFIRE.x + Math.cos(a) * postR;
      const z = CAMPFIRE.z + Math.sin(a) * postR;
      const y = Math.max(campfire.height, this.field.surfaceHeight(x, z));
      out.push(paint(new THREE.CylinderGeometry(0.05, 0.07, 2.1, 5).translate(x, y + 1.05, z), PALETTE.woodDark));
      ring.push(new THREE.Vector3(x, y + 2.05, z));
    }
    for (let i = 0; i < 6; i++) this.string(ring[i], ring[(i + 1) % 6], bulbs, lines, false, 0.08);

    // Up the signpost: a spiral.
    for (let i = 0; i < 18; i++) {
      const t = i / 17;
      const a = t * Math.PI * 7;
      bulbs.push({ x: SIGNPOST.x + Math.cos(a) * 0.17, y: plaza.height + 0.5 + t * 1.9, z: SIGNPOST.z + Math.sin(a) * 0.17, color: WARM[i % WARM.length], kind: 0, tier: i % 3, path: false, scale: 0.9 });
    }
  }

  /** Season changed (checked about once a minute). */
  apply(a: AdventInfo) {
    const on = a.phase !== 'none';
    this.info = a;
    if (on !== this.group.visible) {
      this.group.visible = on;
      for (const c of this.colliderList) {
        const i = this.colliders.indexOf(c);
        if (on && i < 0) this.colliders.push(c);
        else if (!on && i >= 0) this.colliders.splice(i, 1);
      }
    }
    this.flames.count = on ? a.candles : 0;
    this.flameGlow.geometry.setDrawRange(0, on ? a.candles : 0);
    this.topper.visible = on;
    this.topperGlow.visible = on;
    const { title, subtitle } = adventLabel(a);
    const text = on ? `${title} · ${subtitle}` : '';
    if (text !== this.labelText) {
      this.labelText = text;
      if (this.label) {
        this.label.removeFromParent();
        disposeSprite(this.label);
        this.label = null;
      }
      if (on) {
        this.label = createLabelSprite(title, subtitle);
        this.label.scale.multiplyScalar(0.62);
        this.label.position.set(XMAS_WREATH.x, PLAZA_DISC_TOP + 1.35, XMAS_WREATH.z);
        this.label.visible = false;
        this.group.add(this.label);
      }
    }
  }

  update(f: ChristmasFrame) {
    const a = this.info;
    if (!this.group.visible || !a) return;
    // Frozen behind a covering sheet (render on demand) and under reduced motion.
    if (!f.covered && !f.reducedMotion) this.time = (this.time + f.dt) % 4000;
    const t = this.time;

    // Quality: draw a prefix of the tier-sorted bulbs.
    const tier = QUALITY_TIERS[f.quality];
    if (tier !== this.tier) {
      this.tier = tier;
      this.bulbs.count = this.tierEnd[tier];
      this.glow.geometry.setDrawRange(0, this.tierEnd[tier]);
    }

    // Dusk → night: lights come up gently; by day they are small dim beads.
    const dusk = smoothstep(f.night, 0.05, 0.75);
    const level = 0.5 + 1.75 * dusk;
    this.bulbUniforms.uLevel.value = level;
    this.staticMat.emissive.setRGB(0.07 * dusk, 0.055 * dusk, 0.035 * dusk);
    this.bulbUniforms.uTime.value = t;
    const glowOp = 0.85 * dusk;
    this.glow.material.opacity = glowOp;
    this.glow.visible = glowOp > 0.01;

    // Wreath flames: each flickers on its own (5 matrices at most, no allocation).
    for (let i = 0; i < this.flames.count; i++) {
      const p = this.flameSpots[i];
      const fl = f.reducedMotion ? 1 : 1 + 0.12 * Math.sin(t * 9.3 + i * 1.9) + 0.07 * Math.sin(t * 15.1 + i * 3.1);
      this.s.set(1, fl, 1);
      this.q.identity();
      this.m.compose(p, this.q, this.s);
      this.flames.setMatrixAt(i, this.m);
    }
    this.flames.instanceMatrix.needsUpdate = true;
    this.flameGlow.material.opacity = 0.35 + 0.6 * dusk;
    this.flameGlow.material.size = f.reducedMotion ? 0.55 : 0.55 + 0.04 * Math.sin(t * 7.7);

    // Topper: soft gold in Advent, bright with a glow from Christmas Eve evening.
    const k = a.topper;
    this.topperColor.copy(this.topperSoft).lerp(this.topperBright, smoothstep(k, 0.3, 1)).multiplyScalar(0.9 + 0.6 * k * (0.4 + 0.6 * dusk));
    this.topper.material.color.copy(this.topperColor);
    if (!f.reducedMotion) {
      this.topper.rotation.y = t * 0.35;
      this.signStar.rotation.y = t * 0.6;
    }
    const tg = k * (0.12 + 0.88 * dusk) * (k >= 0.99 ? 1 : 0.55);
    this.topperGlow.material.opacity = Math.min(0.75, tg);
    const gs = 0.9 + 1.3 * k * (0.5 + 0.5 * dusk);
    this.topperGlow.scale.set(gs, gs, 1);
    this.topperGlow.visible = tg > 0.01;

    // Star of Bethlehem: only at night, veiled by cloud and fog.
    const nightK = smoothstep(f.night, 0.5, 0.9);
    const clear = (1 - smoothstep(f.cloud, 0.15, 0.75)) * smoothstep(f.fogFar, 45, 90);
    const star = a.star * nightK * clear;
    this.stats.star = star;
    this.stats.level = level;
    this.stats.glow = tg;
    this.sky.visible = star > 0.01;
    if (this.sky.visible) {
      this.sky.position.copy(f.camera.position).addScaledVector(STAR_DIR, 400);
      const tw = f.reducedMotion ? 1 : 0.93 + 0.07 * Math.sin(t * 1.3) * Math.sin(t * 0.47 + 1);
      this.sky.material.opacity = Math.min(1, 0.25 + star) * tw;
      const sc = (20 + 26 * star) * tw;
      this.sky.scale.set(sc, sc, 1);
    }

    // Wreath label when the player stands near.
    if (this.label) {
      const d = f.focus ? Math.hypot(f.focus.x - XMAS_WREATH.x, f.focus.z - XMAS_WREATH.z) : Infinity;
      const op = 1 - smoothstep(d, 4, 5.5);
      this.label.material.opacity = op;
      this.label.visible = op > 0.01;
      this.stats.labelShown = this.label.visible;
    }
  }

  describe() {
    const a = this.info;
    const on = this.group.visible && !!a;
    const tier = this.tier;
    return {
      phase: a?.phase ?? 'none',
      week: a?.week ?? 0,
      candles: on ? this.flames.count : 0,
      topper: on ? +a!.topper.toFixed(2) : 0,
      topperGlow: on ? +this.stats.glow.toFixed(2) : 0,
      star: on ? +this.stats.star.toFixed(3) : 0,
      starBase: on ? +a!.star.toFixed(3) : 0,
      starVisible: on && this.sky.visible,
      pathBulbs: on ? this.pathByTier[tier] : 0,
      treeBulbs: on ? this.treeByTier[tier] : 0,
      bulbs: on ? this.tierEnd[tier] : 0,
      bulbsAll: this.tierEnd[2],
      lightLevel: +this.stats.level.toFixed(2),
      label: on ? this.labelText : '',
      /** Animation clock (frozen behind a covering sheet and under reduced motion). */
      anim: +this.time.toFixed(2),
      colliders: this.colliders.length,
      labelShown: on && this.stats.labelShown,
      tree: { ...XMAS_TREE, collider: on && this.colliders.includes(this.colliderList[0]) },
      wreath: { ...XMAS_WREATH, collider: on && this.colliders.includes(this.colliderList[1]) },
    };
  }

  dispose() {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    if (this.label) disposeSprite(this.label);
    this.bulbs.dispose();
    this.flames.dispose();
  }
}
