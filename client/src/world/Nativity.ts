import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { NativityCardId } from '../../../shared/nativity';
import { Avatar, DEFAULT_AVATAR, type AvatarLook } from '../entities/Avatar';
import type { GraphicsQuality } from '../game/graphics';
import type { CircleCollider } from './ChunkManager';
import { glowTexture, paint } from './Christmas';
import type { Heightfield } from './Heightfield';
import { createLabelSprite, disposeSprite } from './labels';
import { NAT_ROUTES, NAT_SITES, NAT_SPOTS, natRoute, natSite, type NativitySite } from './nativityLayout';
import { createNatFrame, NAT_PEOPLE, natStory, type NatActor, type NatFrame, type NatPerson } from './nativityStory';
import { patchSurface } from './surface';

/**
 * 성탄 이야기: the nativity story unfolding in biblical order from Advent to
 * Epiphany (see nativityStory.ts for who is where when). Built only while the
 * season is on and disposed after it, so outside the window nothing exists
 * and no collider is added.
 *
 * Draw calls: one merged vertex-coloured mesh for every building and prop,
 * one for the lit windows, one for the paths, one each for the donkey, the
 * camels (instanced), the sheep (instanced), the angels (instanced) and their
 * glow, two small campfires, the baby, the gifts, the star's light; plus the
 * story's people (Avatar, culled by distance). No point lights. Counts follow
 * ⚙ 🎨 화면 quality (sheep, angels of the host, shepherds, culling distance).
 */

const QUALITY = {
  saver: { sheep: 6, host: 4, shepherds: 2, cull: 55 },
  normal: { sheep: 9, host: 6, shepherds: 3, cull: 75 },
  sharp: { sheep: 12, host: 9, shepherds: 3, cull: 95 },
} as const;
const MAX_SHEEP = 12;
const MAX_HOST = 9;

const STONE = 0xe2d4b6;
const STONE_DARK = 0xc9b693;
const ROOF = 0xcdb994;
const WOOD = 0x8a6040;
const WOOD_DARK = 0x5f4330;
const STRAW = 0xd9bd72;
const DOOR = 0x5b3e2b;

type Look = Partial<AvatarLook> & { robe: number; scarf: number; hair: number };
const LOOKS: Record<NatPerson, Look> = {
  mary: { robe: 0x4d6c9c, scarf: 0xf0ebe0, hair: 0x86a3c8, hairStyle: 'long' },
  joseph: { robe: 0x7a5a3c, scarf: 0xc2a878, hair: 0x4a3628, hairStyle: 'short' },
  elizabeth: { robe: 0x84697f, scarf: 0xd9cbb0, hair: 0xe3dacb, hairStyle: 'long' },
  innkeeper: { robe: 0xb59866, scarf: 0x8a3a2a, hair: 0x3a2a20, hairStyle: 'short' },
  shep0: { robe: 0xa39478, scarf: 0x6a5a44, hair: 0xd7cbb0, hairStyle: 'long' },
  shep1: { robe: 0x8e7d62, scarf: 0x7b6a4e, hair: 0x4a3a2c, hairStyle: 'tied' },
  shep2: { robe: 0xb5a98d, scarf: 0x5d6b4f, hair: 0xcfc2a4, hairStyle: 'long' },
  magus0: { robe: 0x5b2f6e, scarf: 0xc9a24a, hair: 0x2f2620, hairStyle: 'short' },
  magus1: { robe: 0x862d2d, scarf: 0xd6b25a, hair: 0x8f8579, hairStyle: 'short' },
  magus2: { robe: 0x234870, scarf: 0xc9a24a, hair: 0x1e1814, hairStyle: 'short' },
};

const smoothstep = (x: number, a: number, b: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface NativityFrame {
  dt: number;
  elapsed: number;
  /** The story's clock (KST ms). */
  ms: number;
  /** 0 day .. 1 night (the sky). */
  night: number;
  camera: THREE.Camera;
  focus: THREE.Vector3 | null;
  reducedMotion: boolean;
  covered: boolean;
  quality: GraphicsQuality;
}

interface Person {
  id: NatPerson;
  avatar: Avatar;
  holder: THREE.Group;
  tilt: THREE.Group;
  pose: string;
  extras: THREE.Object3D[];
}

interface Fire {
  group: THREE.Group;
  flames: THREE.InstancedMesh;
  glow: THREE.Sprite;
}

/** Simple placed part: geometry built at the origin, then turned by yaw and moved. */
function at(g: THREE.BufferGeometry, x: number, y: number, z: number, yaw = 0): THREE.BufferGeometry {
  if (yaw) g.rotateY(yaw);
  return g.translate(x, y, z);
}

export class NativityWorld {
  readonly group = new THREE.Group();
  private built: Built | null = null;
  private readonly frame: NatFrame = createNatFrame();
  private on = false;
  private quality: GraphicsQuality = 'sharp';
  private time = 0;
  private readonly tmpV = new THREE.Vector3();
  private readonly sphere = new THREE.Sphere();
  private stats = { visiblePeople: 0, labels: 0, sheep: 0, host: 0 };

  constructor(
    private readonly field: Heightfield,
    private readonly colliders: CircleCollider[],
  ) {
    this.group.name = 'nativity';
    this.group.visible = false;
  }

  /** In the Advent → Epiphany window? (checked about once a minute). Builds on entry, disposes after. */
  apply(inWindow: boolean) {
    if (inWindow === this.on) return;
    this.on = inWindow;
    if (inWindow) {
      this.built = new Built(this.field);
      this.group.add(this.built.root);
      for (const c of this.built.colliders) this.colliders.push(c);
    } else if (this.built) {
      for (const c of this.built.colliders) {
        const i = this.colliders.indexOf(c);
        if (i >= 0) this.colliders.splice(i, 1);
      }
      this.built.root.removeFromParent();
      this.built.dispose();
      this.built = null;
    }
    this.group.visible = inWindow;
  }

  get active(): boolean {
    return this.on && !!this.built;
  }

  update(f: NativityFrame) {
    const b = this.built;
    if (!b) return;
    if (!f.covered && !f.reducedMotion) this.time = (this.time + f.dt) % 4000;
    this.quality = f.quality;
    const q = QUALITY[f.quality];
    const fr = this.frame;
    natStory(f.ms, fr, q.shepherds);
    if (!fr.on) {
      b.root.visible = false;
      return;
    }
    b.root.visible = true;
    const t = this.time;
    const night = f.night;
    const cam = f.camera.position;

    // People.
    let visible = 0;
    for (const p of b.people) {
      const a = fr.people[p.id];
      const show = a.on && Math.hypot(a.x - cam.x, a.z - cam.z) < q.cull;
      p.holder.visible = show;
      if (!show) continue;
      visible++;
      this.pose(p, a, fr);
      p.avatar.animate(f.covered ? 0 : f.dt, a.pose === 'walk' ? 1.6 + a.speed : 0, f.elapsed);
      if (p.id === 'innkeeper') p.avatar.setHeadYaw(fr.innkeeperShake * 0.45);
    }
    this.stats.visiblePeople = visible;

    // Donkey and camels: placed, a gentle bob while walking (skipped when far: nobody sees them).
    const far = q.cull + 25;
    b.placeAnimal(b.donkey, fr.donkey, t, 0, Math.hypot(fr.donkey.x - cam.x, fr.donkey.z - cam.z) < far);
    for (let i = 0; i < 3; i++) b.placeCamel(i, fr.camels[i], t, Math.hypot(fr.camels[i].x - cam.x, fr.camels[i].z - cam.z) < far);
    b.camels.instanceMatrix.needsUpdate = true;

    // Sheep: quality count, grazing round the flock's centre (or following it).
    const sheep = fr.flock.on && Math.hypot(fr.flock.x - cam.x, fr.flock.z - cam.z) < far ? q.sheep : 0;
    b.placeSheep(fr, sheep, t);
    this.stats.sheep = sheep;

    // Angels: Gabriel / the angel of the dream, and the host over the field.
    const host = fr.host ? q.host : 0;
    this.stats.host = host;
    b.placeAngels(fr, host, t, night);

    // Fires, baby, gifts, the star's light.
    for (let i = 0; i < 2; i++) b.placeFire(i, fr.fires[i], t, night, f.reducedMotion);
    b.placeBaby(fr, night, t);
    b.gifts.visible = fr.gifts;
    b.placeBeam(fr, night, t);
    b.setNight(night, fr.baby === 'manger' || fr.people.mary.x > NAT_SPOTS.stable.x - 3);

    // Place labels when near.
    let labels = 0;
    for (const l of b.labels) {
      const d = f.focus ? Math.hypot(f.focus.x - l.site.x, f.focus.z - l.site.z) : Infinity;
      const near = l.site.id === 'bethlehem' ? 48 : 30;
      // Hidden right at the place (the HUD names it) so it never covers the scene.
      const op = (1 - smoothstep(d, near - 8, near)) * smoothstep(d, 7, 11);
      l.sprite.material.opacity = op;
      l.sprite.visible = op > 0.01;
      if (l.sprite.visible) labels++;
    }
    this.stats.labels = labels;
  }

  /** Apply a story pose to an avatar (no allocation). */
  private pose(p: Person, a: NatActor, fr: NatFrame) {
    const y = this.field.surfaceHeight(a.x, a.z);
    p.holder.position.set(a.x, y, a.z);
    p.holder.rotation.y = a.yaw;
    if (a.pose !== p.pose) {
      p.pose = a.pose;
      p.tilt.rotation.set(0, 0, 0);
      p.tilt.position.set(0, 0, 0);
      if (a.pose === 'kneel') p.avatar.setSeated(true, 'pray');
      else if (a.pose === 'sit' || a.pose === 'ride') p.avatar.setSeated(true, 'sit', a.seat);
      else p.avatar.setSeated(false);
      if (a.pose === 'sleep') {
        // Lying on his back by the wall, head on a rolled cloak.
        p.tilt.rotation.x = -Math.PI / 2;
        p.tilt.position.set(0, 0.24, 0.75);
      }
    }
    // Riders sit on the animal's back: lean with the stride.
    if (a.pose === 'ride') p.tilt.position.y = a.speed > 0 ? Math.abs(Math.sin(this.time * 4.2)) * 0.035 : 0;
    void fr;
  }

  /** The card for a tap on the world (ray), when the player is close enough. */
  pick(ray: THREE.Ray, px: number, pz: number, reach = 16): NativityCardId | null {
    if (!this.built || !this.frame.on) return null;
    const fr = this.frame;
    let best: NativityCardId | null = null;
    let bestD = Infinity;
    for (let i = 0; i < fr.anchorCount; i++) {
      const a = fr.anchors[i];
      if (Math.hypot(a.x - px, a.z - pz) > reach) continue;
      this.sphere.center.set(a.x, this.field.surfaceHeight(a.x, a.z) + 1, a.z);
      this.sphere.radius = 2.4;
      if (ray.intersectSphere(this.sphere, this.tmpV)) {
        const d = this.tmpV.distanceTo(ray.origin);
        if (d < bestD) {
          bestD = d;
          best = a.card;
        }
      }
    }
    if (!best && fr.host && this.built.hostCentre) {
      const c = this.built.hostCentre;
      if (Math.hypot(c.x - px, c.z - pz) < reach + 10) {
        this.sphere.center.copy(c);
        this.sphere.radius = 7;
        if (ray.intersectsSphere(this.sphere)) best = 'angels';
      }
    }
    return best;
  }

  /** The card the player stands by (E / action button), or null. */
  near(px: number, pz: number, reach = 4.5): NativityCardId | null {
    if (!this.built || !this.frame.on) return null;
    const fr = this.frame;
    let best: NativityCardId | null = null;
    let bestD = reach;
    for (let i = 0; i < fr.anchorCount; i++) {
      const a = fr.anchors[i];
      const d = Math.hypot(a.x - px, a.z - pz);
      if (d < bestD) {
        bestD = d;
        best = a.card;
      }
    }
    return best;
  }

  /** The story place the player is at (HUD place name), in season only. */
  placeAt(px: number, pz: number): string | null {
    if (!this.built) return null;
    for (const s of NAT_SITES) if (Math.hypot(px - s.x, pz - s.z) < s.radius + 3) return s.name;
    return null;
  }

  /** Screen anchor of a card spot (tests tap it like a player would). */
  anchorOf(card: NativityCardId): { x: number; y: number; z: number } | null {
    const fr = this.frame;
    for (let i = 0; i < fr.anchorCount; i++) {
      const a = fr.anchors[i];
      if (a.card === card) return { x: a.x, y: this.field.surfaceHeight(a.x, a.z) + 1, z: a.z };
    }
    if (card === 'angels' && fr.host && this.built?.hostCentre) return { x: this.built.hostCentre.x, y: this.built.hostCentre.y, z: this.built.hostCentre.z };
    return null;
  }

  describe() {
    const fr = this.frame;
    const b = this.built;
    const on = !!b && fr.on;
    const actor = (a: NatActor) => (a.on ? { on: true, x: +a.x.toFixed(2), z: +a.z.toFixed(2), pose: a.pose, dist: +a.dist.toFixed(2), speed: +a.speed.toFixed(2) } : { on: false });
    const people: Record<string, unknown> = {};
    for (const p of NAT_PEOPLE) people[p] = on ? actor(fr.people[p]) : { on: false };
    return {
      built: !!b,
      on,
      scene: on ? fr.scene : null,
      sceneDay: on ? fr.sceneDay : 0,
      people,
      donkey: on ? actor(fr.donkey) : { on: false },
      camels: on ? fr.camels.map(actor) : [],
      angel: on && fr.angel.on ? { on: true, x: +fr.angel.x.toFixed(2), z: +fr.angel.z.toFixed(2), y: +fr.angel.y.toFixed(2) } : { on: false },
      host: on ? this.stats.host : 0,
      sheep: on ? this.stats.sheep : 0,
      baby: on ? fr.baby : 'none',
      beam: on && fr.beam,
      gifts: on && fr.gifts,
      fires: on ? fr.fires.filter((x) => x.on).length : 0,
      anchors: on ? fr.anchors.slice(0, fr.anchorCount).map((a) => ({ card: a.card, x: +a.x.toFixed(2), z: +a.z.toFixed(2) })) : [],
      visiblePeople: on ? this.stats.visiblePeople : 0,
      labels: on ? this.stats.labels : 0,
      colliders: b ? b.colliders.filter((c) => this.colliders.includes(c)).length : 0,
      quality: this.quality,
      anim: +this.time.toFixed(2),
    };
  }

  dispose() {
    this.apply(false);
  }
}

/** Everything that exists only in season (built on entry, disposed on exit). */
class Built {
  readonly root = new THREE.Group();
  readonly colliders: CircleCollider[] = [];
  readonly people: Person[] = [];
  readonly labels: { site: NativitySite; sprite: THREE.Sprite }[] = [];
  readonly donkey: THREE.Mesh;
  readonly camels: THREE.InstancedMesh;
  readonly sheep: THREE.InstancedMesh;
  readonly angels: THREE.InstancedMesh;
  private readonly angelGlow: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private readonly glory: THREE.Sprite;
  hostCentre: THREE.Vector3 | null = null;
  private readonly fires: Fire[] = [];
  private readonly baby: THREE.Group;
  private readonly babyGlow: THREE.Sprite;
  readonly gifts: THREE.Mesh;
  private readonly beam: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly beamStar: THREE.Sprite;
  private readonly windowMat: THREE.MeshBasicMaterial;
  private readonly staticMat: THREE.MeshLambertMaterial;
  private readonly animalMat: THREE.MeshLambertMaterial;
  private readonly lamp: THREE.Sprite;
  private warmth = -1;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly s = new THREE.Vector3();
  private readonly p = new THREE.Vector3();
  private readonly col = new THREE.Color();
  private readonly windowDay = new THREE.Color(0x4a3a2c);
  private readonly windowNight = new THREE.Color(0xffc979);
  /** Sheep: fixed offsets round the flock's centre and their own grazing phase. */
  private readonly sheepSpots: { x: number; z: number; yaw: number; ph: number }[] = [];

  constructor(private readonly field: Heightfield) {
    this.root.name = 'nativity-built';
    const statics: THREE.BufferGeometry[] = [];
    const windows: THREE.BufferGeometry[] = [];
    this.buildPlaces(statics, windows);

    const staticGeo = this.keep(mergeGeometries(statics)!);
    for (const g of statics) g.dispose();
    this.staticMat = this.mat(patchSurface(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }), 'solid'));
    const staticMesh = new THREE.Mesh(staticGeo, this.staticMat);
    staticMesh.castShadow = true;
    staticMesh.receiveShadow = true;
    staticMesh.name = 'nativity-places';
    this.root.add(staticMesh);

    const winGeo = this.keep(mergeGeometries(windows)!);
    for (const g of windows) g.dispose();
    this.windowMat = this.mat(new THREE.MeshBasicMaterial({ color: this.windowDay.clone() }));
    this.root.add(new THREE.Mesh(winGeo, this.windowMat));

    this.buildPaths();
    this.buildLabels();

    const glowTex = glowTexture();
    this.textures.push(glowTex);

    // Animals.
    this.animalMat = this.mat(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
    this.donkey = new THREE.Mesh(this.keep(this.donkeyGeo()), this.animalMat);
    this.donkey.castShadow = true;
    this.root.add(this.donkey);
    const animalMat = this.animalMat;
    this.camels = new THREE.InstancedMesh(this.keep(this.camelGeo()), animalMat, 3);
    this.camels.castShadow = true;
    this.camels.frustumCulled = false;
    const tints = [0xffffff, 0xeee4d6, 0xfff3e2];
    for (let i = 0; i < 3; i++) this.camels.setColorAt(i, this.col.setHex(tints[i]));
    this.root.add(this.camels);
    this.sheep = new THREE.InstancedMesh(this.keep(this.sheepGeo()), animalMat, MAX_SHEEP);
    this.sheep.castShadow = true;
    this.sheep.frustumCulled = false;
    this.sheep.count = 0;
    for (let i = 0; i < MAX_SHEEP; i++) {
      // Golden-angle scatter, tighter in the middle.
      const a = i * 2.39996;
      const r = 0.9 + Math.sqrt(i) * 0.85;
      this.sheepSpots.push({ x: Math.cos(a) * r, z: Math.sin(a) * r, yaw: a * 1.7, ph: (i * 0.618) % 1 });
    }
    this.root.add(this.sheep);

    // Angels: unlit white figures (they shine by themselves) with a soft additive glow, no lights.
    this.angels = new THREE.InstancedMesh(this.keep(this.angelGeo()), this.mat(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, emissive: 0x9c968b })), 1 + MAX_HOST);
    this.angels.frustumCulled = false;
    this.angels.count = 0;
    this.root.add(this.angels);
    const gpos = new Float32Array((1 + MAX_HOST) * 3);
    const gGeo = this.keep(new THREE.BufferGeometry());
    gGeo.setAttribute('position', new THREE.BufferAttribute(gpos, 3));
    this.angelGlow = new THREE.Points(
      gGeo,
      this.mat(new THREE.PointsMaterial({ size: 3.4, map: glowTex, color: 0xfff1d6, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, opacity: 0.5 })),
    );
    this.angelGlow.frustumCulled = false;
    this.root.add(this.angelGlow);
    // "The glory of the Lord shone round about them" (Luke 2:9): a wide soft light over the field.
    this.glory = new THREE.Sprite(this.mat(new THREE.SpriteMaterial({ map: glowTex, color: 0xfff0cc, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, opacity: 0 })) as THREE.SpriteMaterial);
    this.glory.visible = false;
    this.root.add(this.glory);

    // Two little campfires (the road camp and the shepherds').
    const stones = this.keep(this.fireGeo());
    const fireMat = this.mat(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
    const flameGeo = this.keep(new THREE.ConeGeometry(0.11, 0.42, 5).translate(0, 0.21, 0));
    const flameMat = this.mat(new THREE.MeshBasicMaterial({ color: 0xffb057 }));
    for (let i = 0; i < 2; i++) {
      const group = new THREE.Group();
      group.add(new THREE.Mesh(stones, fireMat));
      const flames = new THREE.InstancedMesh(flameGeo, flameMat, 3);
      flames.frustumCulled = false;
      group.add(flames);
      const glow = new THREE.Sprite(this.mat(new THREE.SpriteMaterial({ map: glowTex, color: 0xff9a45, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })) as THREE.SpriteMaterial);
      glow.position.y = 0.45;
      group.add(glow);
      group.visible = false;
      this.root.add(group);
      this.fires.push({ group, flames, glow });
    }

    // The child: swaddled, in the manger or in Mary's arms.
    this.baby = new THREE.Group();
    const babyGeo = this.keep(this.babyGeo());
    this.baby.add(new THREE.Mesh(babyGeo, this.mat(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, emissive: 0x4a4030 }))));
    this.baby.scale.setScalar(1.3);
    this.babyGlow = new THREE.Sprite(this.mat(new THREE.SpriteMaterial({ map: glowTex, color: 0xffe9b8, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, opacity: 0 })) as THREE.SpriteMaterial);
    this.babyGlow.scale.set(1.4, 1.4, 1);
    this.baby.add(this.babyGlow);
    this.baby.visible = false;
    this.root.add(this.baby);

    // Gold, frankincense and myrrh before the kneeling magi.
    this.gifts = new THREE.Mesh(this.keep(this.giftsGeo()), this.mat(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })));
    this.gifts.visible = false;
    this.root.add(this.gifts);

    // The star that "stood over where the young child was" and its soft light.
    const beamGeo = this.keep(this.beamGeo());
    this.beam = new THREE.Mesh(beamGeo, this.mat(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, side: THREE.DoubleSide, opacity: 0 })) as THREE.MeshBasicMaterial);
    this.beam.visible = false;
    this.beam.frustumCulled = false;
    this.root.add(this.beam);
    this.beamStar = new THREE.Sprite(this.mat(new THREE.SpriteMaterial({ map: glowTex, color: 0xfff4d8, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })) as THREE.SpriteMaterial);
    this.beamStar.visible = false;
    this.root.add(this.beamStar);

    // The stable's hanging lamp: a warm glow after dark once the family is there.
    this.lamp = new THREE.Sprite(this.mat(new THREE.SpriteMaterial({ map: glowTex, color: 0xffb862, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, opacity: 0 })) as THREE.SpriteMaterial);
    {
      const s = NAT_SPOTS.stable;
      // Local (-0.6, h - 0.5, d/2 - 0.1) turned by the stable's yaw (-90°).
      this.lamp.position.set(s.x - (s.d / 2 - 0.1), this.ground(s.x, s.z) - 0.05 + s.h - 0.5, s.z - 0.6);
    }
    this.lamp.scale.set(2.6, 2.6, 1);
    this.root.add(this.lamp);

    this.buildPeople();
  }

  private keep<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private mat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  private ground(x: number, z: number) {
    return this.field.surfaceHeight(x, z);
  }

  // ------------------------------------------------------------------ places

  /** A flat-roofed limestone house (door on its local +z face), its windows into `win`. */
  private house(out: THREE.BufferGeometry[], win: THREE.BufferGeometry[], s: { x: number; z: number; yaw: number; w: number; d: number; h: number }, wall = STONE, upper = false) {
    const y = Math.min(this.ground(s.x - s.w / 2, s.z), this.ground(s.x + s.w / 2, s.z), this.ground(s.x, s.z - s.d / 2), this.ground(s.x, s.z + s.d / 2)) - 0.15;
    const put = (g: THREE.BufferGeometry, col: number, lx: number, ly: number, lz: number) => {
      // Local offsets turn with the house.
      const c = Math.cos(s.yaw);
      const sn = Math.sin(s.yaw);
      out.push(paint(at(g, s.x + lx * c + lz * sn, y + ly, s.z - lx * sn + lz * c, s.yaw), col));
    };
    const putWin = (g: THREE.BufferGeometry, lx: number, ly: number, lz: number) => {
      const c = Math.cos(s.yaw);
      const sn = Math.sin(s.yaw);
      win.push(at(g, s.x + lx * c + lz * sn, y + ly, s.z - lx * sn + lz * c, s.yaw));
    };
    const { w, d, h } = s;
    put(new THREE.BoxGeometry(w, h, d), wall, 0, h / 2, 0);
    // Flat roof slab with a low parapet.
    put(new THREE.BoxGeometry(w + 0.3, 0.16, d + 0.3), ROOF, 0, h + 0.08, 0);
    put(new THREE.BoxGeometry(w + 0.3, 0.22, 0.12), STONE_DARK, 0, h + 0.27, d / 2 + 0.09);
    put(new THREE.BoxGeometry(w + 0.3, 0.22, 0.12), STONE_DARK, 0, h + 0.27, -d / 2 - 0.09);
    put(new THREE.BoxGeometry(0.12, 0.22, d + 0.3), STONE_DARK, w / 2 + 0.09, h + 0.27, 0);
    put(new THREE.BoxGeometry(0.12, 0.22, d + 0.3), STONE_DARK, -w / 2 - 0.09, h + 0.27, 0);
    // Roof beams poking out.
    for (let i = -1; i <= 1; i++) put(new THREE.BoxGeometry(0.1, 0.1, 0.35), WOOD_DARK, i * w * 0.32, h - 0.12, d / 2 + 0.12);
    if (upper) {
      put(new THREE.BoxGeometry(w * 0.55, h * 0.55, d * 0.6), wall, -w * 0.18, h + (h * 0.55) / 2 + 0.16, -d * 0.12);
      put(new THREE.BoxGeometry(w * 0.55 + 0.25, 0.14, d * 0.6 + 0.25), ROOF, -w * 0.18, h + h * 0.55 + 0.22, -d * 0.12);
      putWin(new THREE.PlaneGeometry(0.42, 0.42), -w * 0.18, h + h * 0.3 + 0.16, -d * 0.12 + d * 0.3 + 0.01);
    }
    // Door with a lintel, and two windows.
    put(new THREE.BoxGeometry(0.95, 1.75, 0.08), DOOR, 0, 0.875 + 0.15, d / 2 + 0.03);
    put(new THREE.BoxGeometry(1.25, 0.14, 0.16), WOOD, 0, 1.95, d / 2 + 0.05);
    put(new THREE.BoxGeometry(1.6, 0.12, 0.6), STONE_DARK, 0, 0.18, d / 2 + 0.3);
    putWin(new THREE.PlaneGeometry(0.5, 0.5), -w * 0.32, h * 0.6, d / 2 + 0.01);
    putWin(new THREE.PlaneGeometry(0.5, 0.5), w * 0.32, h * 0.6, d / 2 + 0.01);
    const sideWin = new THREE.PlaneGeometry(0.45, 0.45).rotateY(Math.PI / 2);
    putWin(sideWin, w / 2 + 0.01, h * 0.6, 0);
    this.colliders.push({ x: s.x, z: s.z, r: Math.max(w, d) * 0.5 });
  }

  /** The stable: a stone back wall, timber posts, a sloping straw roof, the manger and straw. Open on its local +z side. */
  private stable(out: THREE.BufferGeometry[]) {
    const s = NAT_SPOTS.stable;
    const y = this.ground(s.x, s.z) - 0.05;
    const c = Math.cos(s.yaw);
    const sn = Math.sin(s.yaw);
    const put = (g: THREE.BufferGeometry, col: number, lx: number, ly: number, lz: number, yaw = 0) => out.push(paint(at(g.rotateY(yaw), s.x + lx * c + lz * sn, y + ly, s.z - lx * sn + lz * c, s.yaw), col));
    const { w, d, h } = s;
    // Back and side walls of rough stone (lower at the sides).
    put(new THREE.BoxGeometry(w, h * 0.8, 0.35), STONE_DARK, 0, h * 0.4, -d / 2);
    put(new THREE.BoxGeometry(0.3, h * 0.55, d * 0.7), STONE_DARK, -w / 2, h * 0.275, -d * 0.15);
    put(new THREE.BoxGeometry(0.3, h * 0.55, d * 0.7), STONE_DARK, w / 2, h * 0.275, -d * 0.15);
    // Front posts and a beam.
    for (const px of [-w / 2 + 0.15, w / 2 - 0.15]) put(new THREE.CylinderGeometry(0.09, 0.11, h, 6), WOOD, px, h / 2, d / 2 - 0.1);
    put(new THREE.BoxGeometry(w + 0.3, 0.16, 0.16), WOOD_DARK, 0, h, d / 2 - 0.1);
    // Sloping straw roof: high at the front, low at the back.
    // Thatch in two layers so it has some thickness, ridge beams beneath.
    const roof = new THREE.BoxGeometry(w + 0.9, 0.22, d + 1.0);
    roof.rotateX(-0.18);
    put(roof, 0xbf9f5e, 0, h * 0.9 + 0.12, 0.1);
    const thatch = new THREE.BoxGeometry(w + 1.1, 0.12, d + 1.2);
    thatch.rotateX(-0.18);
    put(thatch, 0xd3b46f, 0, h * 0.9 + 0.27, 0.1);
    for (const lx of [-w / 3, 0, w / 3]) {
      const rafter = new THREE.BoxGeometry(0.12, 0.12, d + 0.6);
      rafter.rotateX(-0.18);
      put(rafter, WOOD_DARK, lx, h * 0.9 - 0.02, 0.1);
    }
    // Floor straw, two bales, the manger with hay.
    put(new THREE.CylinderGeometry(Math.min(w, d) * 0.48, Math.min(w, d) * 0.5, 0.06, 10), STRAW, 0, 0.08, 0);
    put(new THREE.BoxGeometry(0.85, 0.42, 0.5), STRAW, -w / 2 + 0.75, 0.25, -d / 2 + 0.55);
    put(new THREE.BoxGeometry(0.85, 0.42, 0.5), 0xcfae62, -w / 2 + 0.8, 0.67, -d / 2 + 0.55, 0.15);
    put(new THREE.BoxGeometry(0.85, 0.42, 0.5), 0xd4b468, -w / 2 + 0.7, 0.25, -d / 2 + 1.15, 0.1);
    // A lamp hanging from the front beam.
    put(new THREE.CylinderGeometry(0.012, 0.012, 0.4, 3), WOOD_DARK, -0.6, h - 0.25, d / 2 - 0.1);
    put(new THREE.CylinderGeometry(0.08, 0.1, 0.16, 6), 0xb07a4a, -0.6, h - 0.5, d / 2 - 0.1);
    const m = NAT_SPOTS.manger;
    const my = this.ground(m.x, m.z);
    const mPut = (g: THREE.BufferGeometry, col: number, lx: number, ly: number, lz: number) => out.push(paint(at(g, m.x + lx, my + ly, m.z + lz, 0), col));
    // The manger runs along z (the open side faces -x).
    mPut(new THREE.BoxGeometry(0.62, 0.36, 1.05), WOOD, 0, 0.42, 0);
    mPut(new THREE.BoxGeometry(0.5, 0.1, 0.92), STRAW, 0, 0.58, 0);
    for (const lz of [-0.42, 0.42]) {
      mPut(new THREE.BoxGeometry(0.66, 0.08, 0.08), WOOD_DARK, 0, 0.12, lz);
      mPut(new THREE.BoxGeometry(0.08, 0.32, 0.08), WOOD_DARK, -0.26, 0.2, lz);
      mPut(new THREE.BoxGeometry(0.08, 0.32, 0.08), WOOD_DARK, 0.26, 0.2, lz);
    }
    // Mary's straw bale in front of the manger.
    const mb = { x: m.x - 0.9, z: m.z + 0.85 };
    out.push(paint(at(new THREE.BoxGeometry(0.55, 0.34, 0.45), mb.x, this.ground(mb.x, mb.z) + 0.17, mb.z), STRAW));
    // Colliders: the back and side walls only (the front is open).
    const wx = (lx: number, lz: number) => ({ x: s.x + lx * c + lz * sn, z: s.z - lx * sn + lz * c });
    for (const lx of [-w / 3, 0, w / 3]) this.colliders.push({ ...wx(lx, -d / 2), r: 0.75 });
  }

  /** Lamp-lit windows (a warm glow at night) for every house. */
  private buildPlaces(out: THREE.BufferGeometry[], win: THREE.BufferGeometry[]) {
    const S = NAT_SPOTS;
    this.house(out, win, S.nazarethHouse);
    this.house(out, win, S.elizabethHouse, 0xe6dac0);
    this.house(out, win, S.inn, 0xe8dcc0, true);
    this.house(out, win, S.house, 0xe4d7b9);
    for (const h of S.houses) this.house(out, win, h, 0xdccdae);
    this.stable(out);
    // The inn's sign and lantern hook.
    const inn = S.inn;
    out.push(paint(at(new THREE.BoxGeometry(0.9, 0.42, 0.06), inn.x + 1.6, this.ground(inn.x, inn.z) + 2.35, S.innDoor.z + 0.62), WOOD));

    // A well in Bethlehem's square, palms, a stone bench at the house door.
    const B = natSite('bethlehem');
    const well = { x: B.x - 3, z: B.z + 0.5 };
    const wy = this.ground(well.x, well.z);
    out.push(paint(at(new THREE.CylinderGeometry(0.75, 0.82, 0.7, 10), well.x, wy + 0.35, well.z), STONE_DARK));
    out.push(paint(at(new THREE.CylinderGeometry(0.55, 0.55, 0.05, 10), well.x, wy + 0.69, well.z), 0x4f6f78));
    for (const dx of [-0.6, 0.6]) out.push(paint(at(new THREE.BoxGeometry(0.08, 1.2, 0.08), well.x + dx, wy + 1.0, well.z), WOOD_DARK));
    out.push(paint(at(new THREE.BoxGeometry(1.4, 0.08, 0.1), well.x, wy + 1.58, well.z), WOOD_DARK));
    this.colliders.push({ x: well.x, z: well.z, r: 0.85 });
    for (const [px, pz, s] of [
      [B.x + 11, B.z - 5, 1],
      [B.x - 4, B.z + 12.5, 0.85],
      [B.x + 12.5, B.z + 9.5, 1.1],
      [natSite('nazareth').x + 4.6, natSite('nazareth').z - 2.5, 0.8],
    ]) this.palm(out, px, pz, s);
    const hd = S.houseDoor;
    out.push(paint(at(new THREE.BoxGeometry(0.5, 0.42, 1.2), hd.x, this.ground(hd.x, hd.z) + 0.21, hd.z), STONE_DARK));
    // Nazareth: water jars by the door, Joseph's rolled mat by the wall.
    const N = natSite('nazareth');
    for (const [dx, dz, r] of [
      [1.4, 0.7, 0.2],
      [1.75, 0.45, 0.16],
    ]) {
      const x = N.x + dx;
      const z = N.z + dz;
      out.push(paint(at(new THREE.CylinderGeometry(r * 0.7, r, r * 2.4, 7), x, this.ground(x, z) + r * 1.2, z), 0xb0714f));
    }
    out.push(paint(at(new THREE.BoxGeometry(0.7, 0.025, 1.75), N.x - 2.65, this.ground(N.x - 2.6, N.z + 0.6) + 0.02, N.z + 0.6, Math.PI / 2), 0xa88a62));
    out.push(paint(at(new THREE.CylinderGeometry(0.11, 0.11, 0.6, 6).rotateX(Math.PI / 2), N.x - 3.45, this.ground(N.x - 3.45, N.z + 0.6) + 0.1, N.z + 0.6), 0x7b5a3e));
    // Elizabeth: a fig tree beside the house.
    const E = natSite('elizabeth');
    this.tree(out, E.x + 3.6, E.z - 1, 0x6f8a4a);
    this.tree(out, N.x - 4.4, N.z - 2.8, 0x7d9150);
    // The shepherds' field: a low stone sheepfold (open toward the fire).
    const F = natSite('field');
    const fold = { x: F.x + 6, z: F.z + 3.5, r: 2.6 };
    for (let i = 0; i < 14; i++) {
      const a = (i / 16) * Math.PI * 2 + 2.4;
      const x = fold.x + Math.cos(a) * fold.r;
      const z = fold.z + Math.sin(a) * fold.r;
      // Rough field stones, not blocks: flattened, each turned its own way.
      const stone = new THREE.IcosahedronGeometry(0.42, 0).scale(1.2, 0.62, 0.75).rotateY(-a + (i % 3) * 0.4);
      out.push(paint(at(stone, x, this.ground(x, z) + 0.2, z), i % 3 === 0 ? 0xa39c90 : i % 3 === 1 ? 0xb4ac9e : 0x958e83));
    }
    this.colliders.push({ x: fold.x, z: fold.z - fold.r, r: 0.6 });
  }

  private palm(out: THREE.BufferGeometry[], x: number, z: number, s: number) {
    const y = this.ground(x, z);
    for (let i = 0; i < 5; i++) {
      out.push(paint(at(new THREE.CylinderGeometry(0.13 * s, 0.17 * s, 0.85 * s, 6), x + i * 0.05 * s, y + (0.42 + i * 0.8) * s, z), i % 2 ? 0x8a6a4a : 0x7a5c40));
    }
    const top = y + 4.2 * s;
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      const leaf = new THREE.BoxGeometry(0.34 * s, 0.05, 1.9 * s).translate(0, 0, 0.95 * s);
      leaf.rotateX(0.38);
      leaf.rotateY(a);
      out.push(paint(leaf.translate(x + 0.25 * s, top, z), i % 2 ? 0x5f8a45 : 0x6f9a50));
    }
    this.colliders.push({ x, z, r: 0.3 * s });
  }

  private tree(out: THREE.BufferGeometry[], x: number, z: number, leaf: number) {
    const y = this.ground(x, z);
    out.push(paint(at(new THREE.CylinderGeometry(0.12, 0.18, 1.5, 6), x, y + 0.75, z), 0x7a5c40));
    out.push(paint(at(new THREE.IcosahedronGeometry(1.1, 0), x, y + 2.0, z), leaf));
    out.push(paint(at(new THREE.IcosahedronGeometry(0.75, 0), x + 0.6, y + 1.7, z + 0.3), leaf));
    this.colliders.push({ x, z, r: 0.3 });
  }

  /** Paths in season: a ribbon on the ground along each route (snow settles on it too). */
  private buildPaths() {
    const pos: number[] = [];
    const idx: number[] = [];
    const o = { x: 0, z: 0, yaw: 0 };
    const W = 0.95;
    for (const def of NAT_ROUTES) {
      if (!def.path) continue;
      const r = natRoute(def.id);
      const n = Math.max(2, Math.ceil(r.length / 0.9));
      const base = pos.length / 3;
      for (let i = 0; i <= n; i++) {
        r.at((r.length * i) / n, o);
        const nx = Math.cos(o.yaw);
        const nz = -Math.sin(o.yaw);
        // Ends taper so the path fades into the grass.
        const w = W * (0.55 + 0.45 * Math.min(1, i / 3, (n - i) / 3));
        for (const side of [-1, 1]) {
          const x = o.x + nx * w * side;
          const z = o.z + nz * w * side;
          pos.push(x, this.ground(x, z) + 0.045, z);
        }
        if (i > 0) {
          const a = base + (i - 1) * 2;
          idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
    }
    const g = this.keep(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const m = this.mat(patchSurface(new THREE.MeshLambertMaterial({ color: 0xd6bf90, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, side: THREE.DoubleSide }), 'ground'));
    const mesh = new THREE.Mesh(g, m);
    mesh.receiveShadow = true;
    mesh.name = 'nativity-paths';
    this.root.add(mesh);
  }

  private buildLabels() {
    for (const s of NAT_SITES) {
      const sprite = createLabelSprite(s.name, s.subtitle);
      sprite.scale.multiplyScalar(s.id === 'bethlehem' ? 0.95 : 0.75);
      sprite.position.set(s.x, s.height + (s.id === 'bethlehem' ? 6.5 : s.id === 'field' ? 4.2 : 4.6), s.z);
      sprite.visible = false;
      this.root.add(sprite);
      this.labels.push({ site: s, sprite });
    }
  }

  // ------------------------------------------------------------------ figures

  private buildPeople() {
    const extras = (id: NatPerson): { slot: 'head' | 'handR' | 'body'; obj: THREE.Object3D }[] => {
      const list: { slot: 'head' | 'handR' | 'body'; obj: THREE.Object3D }[] = [];
      const lam = (c: number) => this.mat(new THREE.MeshLambertMaterial({ color: c, flatShading: true }));
      if (id.startsWith('shep')) {
        // A shepherd's staff with a crook.
        const staff = new THREE.Group();
        const wood = lam(0x7a5636);
        const pole = new THREE.Mesh(this.keep(new THREE.CylinderGeometry(0.03, 0.035, 1.75, 5)), wood);
        pole.position.y = -0.2;
        const crook = new THREE.Mesh(this.keep(new THREE.TorusGeometry(0.13, 0.03, 4, 8, Math.PI)), wood);
        crook.position.set(0.13, 0.67, 0);
        staff.add(pole, crook);
        staff.position.set(0, -0.5, 0.06);
        list.push({ slot: 'handR', obj: staff });
      }
      if (id.startsWith('magus')) {
        // A golden crown (a ring of points) on each king.
        const gold = this.mat(new THREE.MeshLambertMaterial({ color: 0xd8b24a, emissive: 0x3a2a08, flatShading: true }));
        const crown = new THREE.Group();
        const band = new THREE.Mesh(this.keep(new THREE.CylinderGeometry(0.25, 0.23, 0.12, 9, 1, true)), gold);
        band.material.side = THREE.DoubleSide;
        crown.add(band);
        const tip = this.keep(new THREE.ConeGeometry(0.045, 0.14, 4));
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          const c = new THREE.Mesh(tip, gold);
          c.position.set(Math.cos(a) * 0.24, 0.12, Math.sin(a) * 0.24);
          crown.add(c);
        }
        const gem = new THREE.Mesh(this.keep(new THREE.OctahedronGeometry(0.04, 0)), lam([0x9a2b3a, 0x2b6a9a, 0x3a8a4a][Number(id.slice(-1))]));
        gem.position.set(0, 0.02, 0.25);
        crown.add(gem);
        crown.position.set(0, 0.5, -0.03);
        list.push({ slot: 'head', obj: crown });
      }
      if (id === 'innkeeper') {
        // A small oil lamp in his hand.
        const lamp = new THREE.Mesh(this.keep(new THREE.SphereGeometry(0.08, 6, 4).scale(1.4, 0.7, 1)), this.mat(new THREE.MeshLambertMaterial({ color: 0xb07a4a, emissive: 0x5a3010 })));
        lamp.position.set(0, -0.58, 0.08);
        list.push({ slot: 'handR', obj: lamp });
      }
      return list;
    };
    for (const id of NAT_PEOPLE) {
      const look = LOOKS[id];
      const avatar = new Avatar({ ...DEFAULT_AVATAR, skin: id.startsWith('magus') && id !== 'magus1' ? 0xc89a74 : DEFAULT_AVATAR.skin, ...look }, true);
      const holder = new THREE.Group();
      const tilt = new THREE.Group();
      holder.add(tilt);
      tilt.add(avatar.root);
      holder.visible = false;
      holder.name = `nat-${id}`;
      const ex = extras(id);
      for (const e of ex) avatar.attach(e.slot, e.obj);
      this.root.add(holder);
      this.people.push({ id, avatar, holder, tilt, pose: '', extras: ex.map((e) => e.obj) });
    }
  }

  private donkeyGeo(): THREE.BufferGeometry {
    const g: THREE.BufferGeometry[] = [];
    const grey = 0x8d8173;
    const light = 0xb9ad9c;
    const dark = 0x6a5e52;
    g.push(paint(new THREE.IcosahedronGeometry(0.42, 1).scale(0.85, 0.72, 1.35).translate(0, 0.78, 0), grey));
    g.push(paint(new THREE.IcosahedronGeometry(0.3, 0).scale(0.9, 0.6, 1.3).translate(0, 0.66, 0), light));
    for (const [x, z] of [
      [-0.18, 0.34],
      [0.18, 0.34],
      [-0.18, -0.36],
      [0.18, -0.36],
    ]) g.push(paint(new THREE.CylinderGeometry(0.06, 0.05, 0.62, 5).translate(x, 0.31, z), dark));
    g.push(paint(new THREE.CylinderGeometry(0.13, 0.17, 0.55, 6).rotateX(-0.75).translate(0, 1.05, 0.55), grey));
    g.push(paint(new THREE.BoxGeometry(0.22, 0.24, 0.46).translate(0, 1.22, 0.82), grey));
    g.push(paint(new THREE.BoxGeometry(0.17, 0.16, 0.16).translate(0, 1.16, 1.06), light));
    for (const x of [-0.07, 0.07]) g.push(paint(new THREE.ConeGeometry(0.05, 0.36, 4).rotateZ(x * 3).translate(x * 1.3, 1.5, 0.7), grey));
    g.push(paint(new THREE.CylinderGeometry(0.03, 0.02, 0.45, 4).rotateX(0.4).translate(0, 0.72, -0.62), dark));
    // A woven saddle blanket.
    g.push(paint(new THREE.BoxGeometry(0.66, 0.08, 0.6).translate(0, 1.07, -0.02), 0x9a3e2c));
    g.push(paint(new THREE.BoxGeometry(0.7, 0.3, 0.5).translate(0, 0.9, -0.02), 0xa85a3a));
    return this.merge(g);
  }

  private camelGeo(): THREE.BufferGeometry {
    const g: THREE.BufferGeometry[] = [];
    const tan = 0xc9ab7c;
    const dark = 0xa48858;
    g.push(paint(new THREE.IcosahedronGeometry(0.62, 1).scale(0.85, 0.72, 1.5).translate(0, 1.45, 0), tan));
    g.push(paint(new THREE.IcosahedronGeometry(0.44, 1).scale(0.95, 0.95, 1.15).translate(0, 1.92, -0.05), tan));
    for (const [x, z] of [
      [-0.25, 0.55],
      [0.25, 0.55],
      [-0.25, -0.55],
      [0.25, -0.55],
    ]) {
      g.push(paint(new THREE.CylinderGeometry(0.11, 0.085, 0.7, 5).translate(x, 0.95, z), tan));
      g.push(paint(new THREE.CylinderGeometry(0.075, 0.07, 0.62, 5).translate(x, 0.31, z), dark));
    }
    // Neck curving up and forward, the head held level.
    g.push(paint(new THREE.CylinderGeometry(0.15, 0.22, 0.75, 6).rotateX(0.95).translate(0, 1.5, 1.05), tan));
    g.push(paint(new THREE.CylinderGeometry(0.13, 0.15, 0.6, 6).rotateX(-0.25).translate(0, 1.95, 1.38), tan));
    g.push(paint(new THREE.BoxGeometry(0.26, 0.26, 0.55).translate(0, 2.25, 1.56), tan));
    g.push(paint(new THREE.BoxGeometry(0.2, 0.18, 0.2).translate(0, 2.18, 1.88), dark));
    for (const x of [-0.1, 0.1]) g.push(paint(new THREE.ConeGeometry(0.04, 0.12, 4).translate(x, 2.43, 1.4), dark));
    // Saddle cloth of rich colours with a gold hem.
    g.push(paint(new THREE.BoxGeometry(0.95, 0.12, 0.8).translate(0, 2.32, -0.05), 0x7a2a3a));
    g.push(paint(new THREE.BoxGeometry(1.08, 0.5, 0.7).translate(0, 1.95, -0.05), 0x2f4a7a));
    g.push(paint(new THREE.BoxGeometry(1.12, 0.07, 0.74).translate(0, 1.7, -0.05), 0xd2a043));
    g.push(paint(new THREE.CylinderGeometry(0.035, 0.02, 0.55, 4).rotateX(0.3).translate(0, 1.35, -0.92), dark));
    return this.merge(g);
  }

  private sheepGeo(): THREE.BufferGeometry {
    const g: THREE.BufferGeometry[] = [];
    g.push(paint(new THREE.IcosahedronGeometry(0.33, 0).scale(0.95, 0.8, 1.25).translate(0, 0.48, 0), 0xf1ece0));
    g.push(paint(new THREE.IcosahedronGeometry(0.2, 0).scale(1, 0.8, 1).translate(0, 0.62, -0.18), 0xe9e2d2));
    g.push(paint(new THREE.BoxGeometry(0.17, 0.18, 0.26).translate(0, 0.55, 0.43), 0x4a3f37));
    for (const x of [-0.11, 0.11]) g.push(paint(new THREE.BoxGeometry(0.12, 0.04, 0.07).translate(x * 1.2, 0.6, 0.38), 0x4a3f37));
    for (const [x, z] of [
      [-0.12, 0.2],
      [0.12, 0.2],
      [-0.12, -0.2],
      [0.12, -0.2],
    ]) g.push(paint(new THREE.CylinderGeometry(0.035, 0.03, 0.3, 4).translate(x, 0.15, z), 0x4a3f37));
    return this.merge(g);
  }

  private angelGeo(): THREE.BufferGeometry {
    const g: THREE.BufferGeometry[] = [];
    const robe = 0xfdfaf2;
    g.push(paint(new THREE.CylinderGeometry(0.2, 0.48, 1.3, 8).translate(0, 0.65, 0), robe));
    g.push(paint(new THREE.CylinderGeometry(0.24, 0.2, 0.24, 8).translate(0, 1.36, 0), 0xfff6dc));
    // Arms raised a little, open in praise.
    for (const s of [-1, 1]) g.push(paint(new THREE.CylinderGeometry(0.07, 0.09, 0.6, 5).rotateZ(-s * 0.7).translate(s * 0.36, 1.2, 0.05), robe));
    g.push(paint(new THREE.IcosahedronGeometry(0.21, 1).translate(0, 1.66, 0), 0xf6e4cf));
    g.push(paint(new THREE.SphereGeometry(0.23, 8, 4, 0, Math.PI * 2, 0, Math.PI * 0.55).rotateX(-0.3).translate(0, 1.7, -0.04), 0xf0d590));
    // Wings: a soft feather shape, swept back and up from the shoulders.
    const wing = new THREE.Shape();
    wing.moveTo(0, 0);
    wing.bezierCurveTo(0.35, 0.55, 0.9, 0.85, 1.15, 0.7);
    wing.bezierCurveTo(0.95, 0.35, 0.8, -0.2, 0.55, -0.65);
    wing.bezierCurveTo(0.4, -0.45, 0.2, -0.25, 0, 0);
    for (const s of [-1, 1]) {
      const w = new THREE.ExtrudeGeometry(wing, { depth: 0.04, bevelEnabled: false, curveSegments: 5 });
      w.scale(0.82, 0.86, 1);
      if (s < 0) w.scale(-1, 1, 1);
      // Swept well back so the figure (face, robe) still reads from the side.
      w.rotateY(s * -1.0);
      g.push(paint(w.translate(s * 0.12, 1.25, -0.16), 0xe9e1cf));
    }
    // Halo.
    g.push(paint(new THREE.TorusGeometry(0.2, 0.028, 5, 18).rotateX(Math.PI / 2 - 0.25).translate(0, 1.98, -0.05), 0xffdf8a));
    return this.merge(g);
  }

  private fireGeo(): THREE.BufferGeometry {
    const g: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      g.push(paint(new THREE.IcosahedronGeometry(0.11, 0).translate(Math.cos(a) * 0.36, 0.05, Math.sin(a) * 0.36), i % 2 ? 0x8a8478 : 0x9e978a));
    }
    for (let i = 0; i < 3; i++) g.push(paint(new THREE.CylinderGeometry(0.04, 0.05, 0.5, 5).rotateZ(Math.PI / 2 - 0.25).rotateY((i / 3) * Math.PI * 2).translate(0, 0.08, 0), 0x5a3e2a));
    return this.merge(g);
  }

  private babyGeo(): THREE.BufferGeometry {
    const g: THREE.BufferGeometry[] = [];
    g.push(paint(new THREE.CapsuleGeometry(0.09, 0.22, 3, 6).rotateX(Math.PI / 2), 0xf4ecdc));
    g.push(paint(new THREE.IcosahedronGeometry(0.075, 1).translate(0, 0.03, 0.2), 0xf0c9a4));
    g.push(paint(new THREE.CapsuleGeometry(0.08, 0.06, 2, 6).rotateX(Math.PI / 2).translate(0, 0.045, 0.21), 0xece2cf));
    return this.merge(g);
  }

  private giftsGeo(): THREE.BufferGeometry {
    const S = NAT_SPOTS.houseDoor;
    const y = this.ground(S.x + 1.2, S.z);
    const g: THREE.BufferGeometry[] = [];
    // Gold: a small chest.
    g.push(paint(new THREE.BoxGeometry(0.36, 0.22, 0.26).translate(S.x + 1.15, y + 0.11, S.z - 1.05), 0xc9a040));
    g.push(paint(new THREE.CylinderGeometry(0.13, 0.13, 0.36, 6, 1, false, 0, Math.PI).rotateZ(Math.PI / 2).translate(S.x + 1.15, y + 0.22, S.z - 1.05), 0xe0bb52));
    // Frankincense: a lidded jar.
    g.push(paint(new THREE.CylinderGeometry(0.1, 0.13, 0.3, 7).translate(S.x + 1.2, y + 0.15, S.z), 0xd8cfc0));
    g.push(paint(new THREE.ConeGeometry(0.11, 0.14, 7).translate(S.x + 1.2, y + 0.37, S.z), 0xc9a040));
    // Myrrh: a dark flask.
    g.push(paint(new THREE.CylinderGeometry(0.05, 0.12, 0.34, 7).translate(S.x + 1.15, y + 0.17, S.z + 1.05), 0x6a3a5a));
    g.push(paint(new THREE.SphereGeometry(0.06, 6, 4).translate(S.x + 1.15, y + 0.38, S.z + 1.05), 0xc9a040));
    return this.merge(g);
  }

  /** A soft vertical shaft: bright under the star, fading toward the ground and the sky (vertex alpha). */
  private beamGeo(): THREE.BufferGeometry {
    const g = new THREE.CylinderGeometry(0.2, 1.2, 14, 12, 6, true).translate(0, 7, 0);
    const pos = g.attributes.position;
    const col = new Float32Array(pos.count * 4);
    for (let i = 0; i < pos.count; i++) {
      const t = pos.getY(i) / 14; // 0 roof .. 1 the star
      const a = Math.sin(Math.PI * Math.min(1, t * 1.15)) * (1 - t * 0.35);
      col.set([1, 0.95, 0.82, Math.max(0, a)], i * 4);
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 4));
    return g;
  }

  private merge(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
    const m = mergeGeometries(list)!;
    for (const g of list) g.dispose();
    return m;
  }

  // ------------------------------------------------------------------ per frame (no allocation)

  placeAnimal(mesh: THREE.Object3D, a: NatActor, t: number, phase: number, near: boolean) {
    mesh.visible = a.on && near;
    if (!a.on) return;
    const bob = a.speed > 0 ? Math.abs(Math.sin(t * 4.2 + phase)) * 0.05 : 0;
    mesh.position.set(a.x, this.ground(a.x, a.z) + bob, a.z);
    mesh.rotation.set(a.speed > 0 ? Math.sin(t * 4.2 + phase) * 0.03 : 0, a.yaw, 0);
  }

  placeCamel(i: number, a: NatActor, t: number, near: boolean) {
    if (!a.on || !near) {
      this.m.makeScale(0, 0, 0);
      this.camels.setMatrixAt(i, this.m);
      return;
    }
    const walk = a.speed > 0;
    const bob = walk ? Math.abs(Math.sin(t * 3.2 + i)) * 0.07 : 0;
    this.p.set(a.x, this.ground(a.x, a.z) + bob, a.z);
    this.e.set(walk ? Math.sin(t * 3.2 + i) * 0.025 : 0, a.yaw, 0);
    this.q.setFromEuler(this.e);
    this.s.set(1, 1, 1);
    this.camels.setMatrixAt(i, this.m.compose(this.p, this.q, this.s));
  }

  placeSheep(fr: NatFrame, count: number, t: number) {
    this.sheep.count = count;
    const fl = fr.flock;
    const c = Math.cos(fl.yaw);
    const sn = Math.sin(fl.yaw);
    for (let i = 0; i < count; i++) {
      const sp = this.sheepSpots[i];
      // Following: the flock squeezes into a line behind the shepherds.
      const ox = fl.speed > 0 ? sp.x * 0.5 : sp.x;
      const oz = fl.speed > 0 ? sp.z * 1.4 : sp.z;
      const x = fl.x + ox * c + oz * sn;
      const z = fl.z - ox * sn + oz * c;
      // Grazing: the head dips and the sheep turns slowly; walking: all face the way.
      const graze = fl.speed > 0 ? 0 : Math.max(0, Math.sin(t * 0.55 + sp.ph * 6.28)) * 0.22;
      const yaw = fl.speed > 0 ? fl.yaw : sp.yaw + Math.sin(t * 0.08 + sp.ph * 9) * 0.6;
      const bob = fl.speed > 0 ? Math.abs(Math.sin(t * 6 + sp.ph * 6.28)) * 0.04 : 0;
      this.p.set(x, this.ground(x, z) + bob, z);
      this.e.set(graze, yaw, 0, 'YXZ');
      this.q.setFromEuler(this.e);
      const s = 0.9 + sp.ph * 0.25;
      this.s.set(s, s, s);
      this.sheep.setMatrixAt(i, this.m.compose(this.p, this.q, this.s));
    }
    this.sheep.instanceMatrix.needsUpdate = true;
  }

  placeAngels(fr: NatFrame, host: number, t: number, night: number) {
    const gpos = this.angelGlow.geometry.attributes.position as THREE.BufferAttribute;
    let n = 0;
    const put = (x: number, y: number, z: number, yaw: number, scale: number) => {
      this.p.set(x, y, z);
      this.e.set(0, yaw, 0, 'YXZ');
      this.q.setFromEuler(this.e);
      this.s.set(scale, scale, scale);
      this.angels.setMatrixAt(n, this.m.compose(this.p, this.q, this.s));
      gpos.setXYZ(n, x, y + 1.25 * scale, z);
      n++;
    };
    const a = fr.angel;
    if (a.on) put(a.x, this.ground(a.x, a.z) + a.y + Math.sin(t * 0.9) * 0.08, a.z, a.yaw, 1.05);
    const F = natSite('field');
    if (host > 0) {
      // An arc above the field, facing the shepherds' fire, gently hovering.
      const fire = NAT_SPOTS.fieldFire;
      const cx = F.x + 1;
      const cz = F.z + 5;
      const gy = F.height;
      for (let i = 0; i < host; i++) {
        const u = host === 1 ? 0.5 : i / (host - 1);
        const ang = -1.15 + u * 2.3;
        const r = 5.5 + (i % 2) * 1.6;
        const x = cx + Math.sin(ang) * r;
        const z = cz + Math.cos(ang) * r * 0.55;
        const y = gy + 4.6 + Math.cos(ang) * 1.6 + (i % 2) * 1.1 + Math.sin(t * 0.7 + i * 1.3) * 0.15;
        put(x, y, z, Math.atan2(fire.x - x, fire.z - z), 1.0 + (i === Math.floor(host / 2) ? 0.25 : 0));
      }
      if (!this.hostCentre) this.hostCentre = new THREE.Vector3();
      this.hostCentre.set(cx, gy + 6, cz);
      this.glory.visible = true;
      this.glory.position.set(cx, gy + 5.2, cz);
      this.glory.scale.set(22, 15, 1);
      this.glory.material.opacity = 0.18 + 0.32 * night;
    } else {
      this.glory.visible = false;
    }
    this.angels.count = n;
    this.angels.instanceMatrix.needsUpdate = true;
    this.angelGlow.geometry.setDrawRange(0, n);
    gpos.needsUpdate = true;
    this.angelGlow.visible = n > 0;
    this.angelGlow.material.opacity = 0.28 + 0.5 * night;
  }

  placeFire(i: number, spot: { on: boolean; x: number; z: number }, t: number, night: number, still: boolean) {
    const f = this.fires[i];
    f.group.visible = spot.on;
    if (!spot.on) return;
    f.group.position.set(spot.x, this.ground(spot.x, spot.z), spot.z);
    for (let k = 0; k < 3; k++) {
      const fl = still ? 1 : 1 + 0.18 * Math.sin(t * 8.7 + k * 2.1) + 0.1 * Math.sin(t * 13.3 + k);
      this.p.set(Math.cos(k * 2.1) * 0.08, 0.06, Math.sin(k * 2.1) * 0.08);
      this.q.identity();
      this.s.set(1 - k * 0.2, fl * (1 - k * 0.15), 1 - k * 0.2);
      f.flames.setMatrixAt(k, this.m.compose(this.p, this.q, this.s));
    }
    f.flames.instanceMatrix.needsUpdate = true;
    const g = 1.5 + 1.2 * night + (still ? 0 : 0.1 * Math.sin(t * 7.1));
    f.glow.scale.set(g, g, 1);
    f.glow.material.opacity = 0.35 + 0.5 * night;
  }

  placeBaby(fr: NatFrame, night: number, t: number) {
    const b = this.baby;
    b.visible = fr.baby !== 'none';
    if (!b.visible) return;
    if (fr.baby === 'manger') {
      const m = NAT_SPOTS.manger;
      b.position.set(m.x, this.ground(m.x, m.z) + 0.68, m.z - 0.05);
      b.rotation.set(0, 0, 0);
    } else {
      // In Mary's arms: in front of her lap, across her body.
      const mary = fr.people.mary;
      const c = Math.sin(mary.yaw);
      const s = Math.cos(mary.yaw);
      b.position.set(mary.x + c * 0.32, this.ground(mary.x, mary.z) + mary.seat + 0.34, mary.z + s * 0.32);
      b.rotation.set(0, mary.yaw + Math.PI / 2, 0.35);
    }
    this.babyGlow.material.opacity = 0.35 + 0.45 * night + Math.sin(t * 0.8) * 0.04;
  }

  placeBeam(fr: NatFrame, night: number, t: number) {
    const on = fr.beam || fr.gifts || fr.baby === 'arms';
    const k = (fr.beam ? 1 : 0.4) * smoothstep(night, 0.15, 0.7);
    const show = on && k > 0.01;
    this.beam.visible = show;
    this.beamStar.visible = show;
    if (!show) return;
    const spot = fr.baby === 'arms' ? NAT_SPOTS.house : NAT_SPOTS.stable;
    const y = this.ground(spot.x, spot.z) + spot.h + 0.45;
    // The shaft comes down onto the roof (never over the figures inside).
    this.beam.position.set(spot.x, y, spot.z);
    this.beam.material.opacity = 0.14 * k;
    this.beamStar.position.set(spot.x, y + 14, spot.z);
    const tw = 0.94 + 0.06 * Math.sin(t * 1.3);
    this.beamStar.scale.set(5.5 * tw, 5.5 * tw, 1);
    this.beamStar.material.opacity = 0.9 * k;
  }

  setNight(night: number, stableLit: boolean) {
    const k = smoothstep(night, 0.1, 0.7);
    this.windowMat.color.copy(this.windowDay).lerp(this.windowNight, k);
    this.staticMat.emissive.setRGB(0.08 * k, 0.06 * k, 0.035 * k);
    this.animalMat.emissive.setRGB(0.07 * k, 0.06 * k, 0.045 * k);
    this.lamp.visible = stableLit && k > 0.01;
    this.lamp.material.opacity = 0.75 * k;
    // Story figures: a warm lift at night (only when it changed).
    if (Math.abs(k - this.warmth) > 0.01) {
      this.warmth = k;
      for (const p of this.people) p.avatar.setWarmth(k);
    }
  }

  dispose() {
    for (const p of this.people) {
      p.avatar.dispose();
      p.holder.removeFromParent();
    }
    for (const l of this.labels) disposeSprite(l.sprite);
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    this.camels.dispose();
    this.sheep.dispose();
    this.angels.dispose();
    for (const f of this.fires) f.flames.dispose();
  }
}
