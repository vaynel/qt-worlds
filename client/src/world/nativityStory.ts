import { nativityClock, type NativityCardId, type NativityClock, type NativityScene } from '../../../shared/nativity';
import { NAT_SPOTS, natRoute, natSite, NatRoute } from './nativityLayout';

/**
 * Where every figure of the nativity story is at an instant: a pure function
 * of the KST time (shared/nativity.ts), so every client shows the same scene.
 * Travel is "rest points by time of day plus walking between them": each day
 * has a few legs at fixed times, walked at a slow walking pace, so progress
 * along a route only ever grows with time. Writes into a preallocated frame
 * (called every frame, no allocation).
 */

export type NatPose = 'stand' | 'walk' | 'kneel' | 'sit' | 'sleep' | 'ride';

export interface NatActor {
  on: boolean;
  x: number;
  z: number;
  yaw: number;
  pose: NatPose;
  /** Walking speed for the animation (m/s), 0 at rest. */
  speed: number;
  /** Seat height for 'sit'/'ride'. */
  seat: number;
  /** Progress along the actor's route (m), -1 when not travelling a route. */
  dist: number;
}

/** The avatars, in a fixed order. */
export const NAT_PEOPLE = ['mary', 'joseph', 'elizabeth', 'innkeeper', 'shep0', 'shep1', 'shep2', 'magus0', 'magus1', 'magus2'] as const;
export type NatPerson = (typeof NAT_PEOPLE)[number];

export interface NatAnchor {
  card: NativityCardId;
  x: number;
  z: number;
}

export interface NatFrame {
  on: boolean;
  scene: NativityScene | null;
  sceneDay: number;
  people: Record<NatPerson, NatActor>;
  donkey: NatActor;
  camels: [NatActor, NatActor, NatActor];
  /** Gabriel (annunciation) or the angel over Joseph's dream. */
  angel: NatActor & { y: number };
  /** The heavenly host over the shepherds' field. */
  host: boolean;
  flock: { on: boolean; x: number; z: number; yaw: number; speed: number };
  baby: 'none' | 'manger' | 'arms';
  fires: [{ on: boolean; x: number; z: number }, { on: boolean; x: number; z: number }];
  /** The star's light on the stable. */
  beam: boolean;
  gifts: boolean;
  /** Lit windows: Elizabeth's house at night while Mary stays there. */
  innkeeperShake: number;
  /** Where tap / E opens a scripture card (up to three). */
  anchors: NatAnchor[];
  anchorCount: number;
}

const actor = (): NatActor => ({ on: false, x: 0, z: 0, yaw: 0, pose: 'stand', speed: 0, seat: 0, dist: -1 });

export function createNatFrame(): NatFrame {
  const people = {} as Record<NatPerson, NatActor>;
  for (const p of NAT_PEOPLE) people[p] = actor();
  return {
    on: false,
    scene: null,
    sceneDay: 0,
    people,
    donkey: actor(),
    camels: [actor(), actor(), actor()],
    angel: { ...actor(), y: 0 },
    host: false,
    flock: { on: false, x: 0, z: 0, yaw: 0, speed: 0 },
    baby: 'none',
    fires: [
      { on: false, x: 0, z: 0 },
      { on: false, x: 0, z: 0 },
    ],
    beam: false,
    gifts: false,
    innkeeperShake: 0,
    anchors: [
      { card: 'annunciation', x: 0, z: 0 },
      { card: 'annunciation', x: 0, z: 0 },
      { card: 'annunciation', x: 0, z: 0 },
    ],
    anchorCount: 0,
  };
}

/** Walking paces (m/s): people with a donkey, Mary alone, shepherds, camels. */
export const PACE = { journey: 0.6, visit: 0.7, shepherds: 0.8, magi: 0.7, village: 0.6 };

const H = (h: number, m = 0) => h * 60 + m;
/** Daily legs (KST minutes): the journey and Mary's walk by day, the magi by night (following the star). */
const JOURNEY_LEGS = [H(9), H(11), H(14), H(16)];
const VISIT_LEGS = [H(8, 30), H(10), H(11, 30), H(13, 30), H(15), H(16, 30)];
const MAGI_LEGS = [H(18, 30), H(20), H(21, 30), H(23)];
const VISIT_DAYS = 3;
/** Camels walk in a line this far apart (m). */
const CAMEL_GAP = 2.8;

const isNight = (minutes: number) => minutes >= H(18) || minutes < H(6);

const tmp = { x: 0, z: 0, yaw: 0 };
const SHEPHERDS = ['shep0', 'shep1', 'shep2'] as const;
const MAGI = ['magus0', 'magus1', 'magus2'] as const;

/**
 * Distance along a route on a travel day: the day's share split into legs that
 * start at fixed times and are walked at `pace`. `moving` is the pace while a
 * leg is under way.
 */
function legs(start: number, end: number, minutes: number, times: readonly number[], pace: number, out: { d: number; moving: number }) {
  const legLen = (end - start) / times.length;
  let d = start;
  let moving = 0;
  for (const t of times) {
    if (minutes < t) break;
    const walked = Math.min(legLen, (minutes - t) * 60 * pace);
    if (walked < legLen) moving = pace;
    d += walked;
  }
  out.d = d;
  out.moving = moving;
}
const legOut = { d: 0, moving: 0 };

/** One walk of a short route starting at `t0` (minutes). Returns the distance walked (clamped). */
function walkOnce(route: NatRoute, t0: number, minutes: number, pace: number, out: { d: number; moving: number }) {
  if (minutes < t0) {
    out.d = 0;
    out.moving = 0;
    return;
  }
  const d = (minutes - t0) * 60 * pace;
  out.d = Math.min(route.length, d);
  out.moving = d < route.length ? pace : 0;
}

function place(a: NatActor, x: number, z: number, yaw: number, pose: NatPose, speed = 0, seat = 0, dist = -1) {
  a.on = true;
  a.x = x;
  a.z = z;
  a.yaw = yaw;
  a.pose = pose;
  a.speed = speed;
  a.seat = seat;
  a.dist = dist;
}

/** Face from (x, z) toward (tx, tz). */
const face = (x: number, z: number, tx: number, tz: number) => Math.atan2(tx - x, tz - z);

function anchor(f: NatFrame, card: NativityCardId, x: number, z: number) {
  if (f.anchorCount >= f.anchors.length) return;
  const a = f.anchors[f.anchorCount++];
  a.card = card;
  a.x = x;
  a.z = z;
}

/** Side offset (left of the facing, metres). */
function side(x: number, z: number, yaw: number, off: number, fwd = 0) {
  tmp.x = x + Math.cos(yaw) * off + Math.sin(yaw) * fwd;
  tmp.z = z - Math.sin(yaw) * off + Math.cos(yaw) * fwd;
}

/** Mary on the donkey with Joseph leading it, at distance `d` along a route (or at rest). */
function holyTravel(f: NatFrame, route: NatRoute, d: number, speed: number) {
  route.at(d, tmp);
  const yaw = tmp.yaw;
  const x = tmp.x;
  const z = tmp.z;
  place(f.donkey, x, z, yaw, speed > 0 ? 'walk' : 'stand', speed, 0, d);
  place(f.people.mary, x, z, yaw, 'ride', speed, 0.92, d);
  route.at(d + 1.5, tmp);
  const jx = tmp.x;
  const jz = tmp.z;
  side(jx, jz, tmp.yaw, -0.45);
  place(f.people.joseph, tmp.x, tmp.z, tmp.yaw, speed > 0 ? 'walk' : 'stand', speed, 0, d + 1.5);
}

/** Night camp beside the road at distance `d`: a little fire, Mary and Joseph resting by it. */
function camp(f: NatFrame, route: NatRoute, d: number, donkey: boolean) {
  route.at(d, tmp);
  const yaw = tmp.yaw;
  const rx = tmp.x;
  const rz = tmp.z;
  side(rx, rz, yaw, 2.2);
  const fx = tmp.x;
  const fz = tmp.z;
  f.fires[0].on = true;
  f.fires[0].x = fx;
  f.fires[0].z = fz;
  side(fx, fz, yaw, 0.2, -1.1);
  place(f.people.mary, tmp.x, tmp.z, face(tmp.x, tmp.z, fx, fz), 'kneel');
  if (donkey) {
    side(fx, fz, yaw, -0.9, 1.0);
    place(f.people.joseph, tmp.x, tmp.z, face(tmp.x, tmp.z, fx, fz), 'kneel');
    side(rx, rz, yaw, -0.6, 0.4);
    place(f.donkey, tmp.x, tmp.z, yaw + 0.5, 'stand');
  }
}

function hideAll(f: NatFrame) {
  for (const p of NAT_PEOPLE) f.people[p].on = false;
  f.donkey.on = false;
  for (const c of f.camels) c.on = false;
  f.angel.on = false;
  f.host = false;
  f.flock.on = false;
  f.flock.speed = 0;
  f.baby = 'none';
  f.fires[0].on = false;
  f.fires[1].on = false;
  f.beam = false;
  f.gifts = false;
  f.innkeeperShake = 0;
  f.anchorCount = 0;
}

// Short village walks (built once).
const B = natSite('bethlehem');
const F = natSite('field');
const S = NAT_SPOTS;
const gateToInn = new NatRoute({ id: 'plaza', path: false, points: [[92, 25], [90, 29], [S.innDoor.x + 0.6, S.innDoor.z - 1.4]] }, 4);
const innToStable = new NatRoute(
  { id: 'plaza', path: false, points: [[S.innDoor.x + 0.6, S.innDoor.z - 1.4], [B.x + 2.5, B.z - 5.5], [B.x + 3.8, B.z + 0.5], [S.stable.x - 2.6, S.stable.z]] },
  4,
);
// Starts on the magi road's last stretch so the caravan (camels in a line) carries on without a jump.
const magiToHouse = new NatRoute({ id: 'plaza', path: false, points: [[120, 39], [104, 41], [B.x + 6, B.z + 7.5], [B.x, B.z + 7], [S.houseDoor.x + 4.6, S.houseDoor.z]] }, 4);
/** Distance along magiToHouse where the magi road ends (104, 41). */
const MAGI_HOUSE_START = (() => {
  let best = 0;
  let bestD = Infinity;
  for (let d = 0; d < 30; d += 0.05) {
    magiToHouse.at(d, tmp);
    const e = Math.hypot(tmp.x - 104, tmp.z - 41);
    if (e < bestD) {
      bestD = e;
      best = d;
    }
  }
  return best;
})();
/** Where the holy family stays in the stable. */
const STABLE = {
  mary: { x: S.manger.x - 0.9, z: S.manger.z + 0.85 },
  joseph: { x: S.manger.x - 1.1, z: S.manger.z - 1.05 },
  donkey: { x: S.stable.x + 1.1, z: S.stable.z + 1.8 },
};

function stable(f: NatFrame, baby: boolean, kneel: boolean) {
  const m = S.manger;
  place(f.people.mary, STABLE.mary.x, STABLE.mary.z, face(STABLE.mary.x, STABLE.mary.z, m.x, m.z), kneel ? 'kneel' : 'sit', 0, 0.42);
  place(f.people.joseph, STABLE.joseph.x, STABLE.joseph.z, face(STABLE.joseph.x, STABLE.joseph.z, m.x, m.z), 'stand');
  place(f.donkey, STABLE.donkey.x, STABLE.donkey.z, Math.PI + 0.25, 'stand');
  if (baby) f.baby = 'manger';
}

function innkeeper(f: NatFrame) {
  place(f.people.innkeeper, S.innDoor.x, S.innDoor.z + 0.5, Math.PI, 'stand');
}

/** Shepherds in their field: standing round the flock by day, kneeling by the fire at night, looking up at the host. */
function field(f: NatFrame, minutes: number, lookUp: boolean, count: number) {
  const fire = S.fieldFire;
  const night = isNight(minutes);
  const ids = SHEPHERDS;
  for (let i = 0; i < count; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.6;
    const r = night ? 1.5 : 3.2;
    const x = fire.x + Math.cos(a) * r;
    const z = fire.z + Math.sin(a) * r;
    if (lookUp) place(f.people[ids[i]], x, z, face(x, z, F.x, F.z + 4), 'stand');
    else if (night) place(f.people[ids[i]], x, z, face(x, z, fire.x, fire.z), 'kneel');
    else place(f.people[ids[i]], x, z, face(x, z, S.flock.x, S.flock.z) + 0.4 * (i - 1), 'stand');
  }
  if (night) {
    f.fires[1].on = true;
    f.fires[1].x = fire.x;
    f.fires[1].z = fire.z;
  }
  f.flock.on = true;
  f.flock.x = S.flock.x;
  f.flock.z = S.flock.z;
  f.flock.yaw = 0.6;
}

const SHEPHERDS_WALK = H(1);
const MAGI_ARRIVE = H(7);
const INN_ARRIVE = H(9);
const INN_LEAVE = H(15);

/** nativityClock, recomputed only when the day (or the Dec 24 18:00 split) changes: no allocation per frame. */
let clockKey = NaN;
let clock: NativityClock | null = null;
function clockAt(ms: number): NativityClock | null {
  const k = ms + 9 * 3600_000;
  const day = Math.floor(k / 86_400_000);
  const minutes = (k - day * 86_400_000) / 60_000;
  const key = day * 2 + (minutes >= 18 * 60 ? 1 : 0);
  if (key !== clockKey) {
    clockKey = key;
    clock = nativityClock(ms);
  }
  if (clock) clock.minutes = minutes;
  return clock;
}

/** Fill `f` for the instant `ms` (KST). `shepherds`: how many shepherds to show (quality). */
export function natStory(ms: number, f: NatFrame, shepherds = 3): NativityClock | null {
  const c = clockAt(ms);
  hideAll(f);
  f.on = !!c;
  f.scene = c?.scene ?? null;
  f.sceneDay = c?.sceneDay ?? 0;
  if (!c) return null;
  const m = c.minutes;
  const day = c.sceneDay;
  const night = isNight(m);
  const N = S.nazarethDoor;
  const E = S.elizabethDoor;

  switch (c.scene) {
    case 'annunciation': {
      place(f.people.mary, N.x, N.z + 0.3, face(N.x, N.z + 0.3, N.x + 1.1, N.z + 2.4), 'kneel');
      place(f.angel, N.x + 1.1, N.z + 2.4, face(N.x + 1.1, N.z + 2.4, N.x, N.z + 0.3), 'stand');
      f.angel.y = 0.55;
      anchor(f, 'annunciation', N.x, N.z + 1.4);
      break;
    }
    case 'visitation': {
      // Joseph at home: asleep by the wall at night with the angel above, by day at his door.
      if (night) {
        place(f.people.joseph, N.x - 2.6, N.z + 0.6, Math.PI / 2, 'sleep');
        place(f.angel, N.x - 2.4, N.z + 1.0, -Math.PI / 2, 'stand');
        f.angel.y = 2.1;
      } else {
        place(f.people.joseph, N.x - 1.6, N.z + 0.4, 0.3, 'stand');
      }
      anchor(f, 'dream', N.x - 1.6, N.z + 0.8);
      const route = natRoute('visit');
      // Mary walks to Elizabeth over the first VISIT_DAYS days, then stays.
      if (day < VISIT_DAYS) {
        const per = route.length / VISIT_DAYS;
        legs(per * day, per * (day + 1), m, VISIT_LEGS, PACE.visit, legOut);
        const d = legOut.d;
        if (night && d > 0) camp(f, route, d, false);
        else {
          route.at(d, tmp);
          place(f.people.mary, tmp.x, tmp.z, tmp.yaw, legOut.moving > 0 ? 'walk' : 'stand', legOut.moving, 0, d);
        }
        anchor(f, 'visitation', f.people.mary.x, f.people.mary.z);
        if (!night) place(f.people.elizabeth, E.x, E.z + 0.2, Math.PI, 'stand');
      } else if (!night) {
        place(f.people.elizabeth, E.x + 0.6, E.z, face(E.x + 0.6, E.z, E.x - 0.6, E.z - 1.1), 'stand');
        place(f.people.mary, E.x - 0.6, E.z - 1.1, face(E.x - 0.6, E.z - 1.1, E.x + 0.6, E.z), 'stand', 0, 0, route.length);
        anchor(f, 'visitation', E.x, E.z - 0.5);
      } else {
        // Night: both inside; the window glows.
        anchor(f, 'visitation', E.x, E.z - 0.5);
      }
      break;
    }
    case 'journey': {
      const route = natRoute('journey');
      const per = route.length / 7;
      legs(per * day, per * (day + 1), m, JOURNEY_LEGS, PACE.journey, legOut);
      const d = legOut.d;
      if (night && d > 0) {
        camp(f, route, d, true);
        f.people.mary.dist = d;
        f.donkey.dist = d;
      } else holyTravel(f, route, d, legOut.moving);
      anchor(f, 'journey', f.donkey.x, f.donkey.z);
      break;
    }
    case 'noroom': {
      innkeeper(f);
      const atDoor = (shake: boolean) => {
        const d = S.innDoor;
        place(f.donkey, d.x + 1.6, d.z - 2.2, 0.4, 'stand');
        place(f.people.mary, d.x + 1.6, d.z - 2.2, 0.4, 'ride', 0, 0.92);
        place(f.people.joseph, d.x + 0.1, d.z - 1.2, 0, 'stand');
        // A slow shake of the head now and then (twice every 14 s).
        if (shake) {
          const t = (m * 60) % 14;
          f.innkeeperShake = t < 2.4 ? Math.sin((t / 2.4) * Math.PI * 4) * Math.sin((t / 2.4) * Math.PI) : 0;
        }
      };
      if (day === 0 && m < INN_ARRIVE) {
        // At the north gate, where the road ended last night (camp until morning).
        const route = natRoute('journey');
        if (night) camp(f, route, route.length, true);
        else holyTravel(f, route, route.length, 0);
      } else if (day === 0 && m < INN_LEAVE) {
        walkOnce(gateToInn, INN_ARRIVE, m, PACE.village, legOut);
        if (legOut.moving > 0) holyTravel(f, gateToInn, legOut.d, legOut.moving);
        else atDoor(true);
      } else if (day === 0) {
        walkOnce(innToStable, INN_LEAVE, m, PACE.village, legOut);
        if (legOut.moving > 0) holyTravel(f, innToStable, legOut.d, legOut.moving);
        else stable(f, false, false);
      } else stable(f, false, false);
      anchor(f, 'noroom', S.innDoor.x, S.innDoor.z - 1);
      if (f.people.mary.x > B.x + 2) anchor(f, 'noroom', S.manger.x - 1.5, S.manger.z);
      break;
    }
    case 'birth':
    case 'shepherds':
    case 'magi': {
      innkeeper(f);
      stable(f, true, c.scene !== 'magi');
      f.beam = night || c.scene === 'birth';
      anchor(f, 'birth', S.manger.x - 1.6, S.manger.z);
      if (c.scene === 'birth' || (c.scene === 'shepherds' && m < SHEPHERDS_WALK)) {
        // The night of the birth: the host of angels over the field until 01:00.
        field(f, H(22), true, shepherds);
        f.host = true;
        anchor(f, 'angels', S.fieldFire.x, S.fieldFire.z);
        if (c.scene === 'shepherds') {
          // Already past midnight: the fire still burns.
          f.fires[1].on = true;
        }
      } else if (c.scene === 'shepherds') {
        // They went with haste (Luke 2:16): one walk from the field, then kneel at the manger all day.
        const route = natRoute('shepherds');
        walkOnce(route, SHEPHERDS_WALK, m, PACE.shepherds, legOut);
        const ids = SHEPHERDS;
        if (legOut.moving > 0) {
          for (let i = 0; i < shepherds; i++) {
            const d = Math.max(0, legOut.d - i * 1.4);
            route.at(d, tmp);
            side(tmp.x, tmp.z, tmp.yaw, (i - 1) * 0.7);
            place(f.people[ids[i]], tmp.x, tmp.z, tmp.yaw, 'walk', legOut.moving, 0, d);
          }
          route.at(Math.max(0, legOut.d - 5), tmp);
          f.flock.on = true;
          f.flock.x = tmp.x;
          f.flock.z = tmp.z;
          f.flock.yaw = tmp.yaw;
          f.flock.speed = legOut.moving;
        } else {
          const m0 = S.manger;
          for (let i = 0; i < shepherds; i++) {
            const x = m0.x - 2.5;
            const z = m0.z - 1.1 + i * 1.1;
            place(f.people[ids[i]], x, z, face(x, z, m0.x, m0.z), 'kneel', 0, 0, route.length);
          }
          f.flock.on = true;
          // The flock waits just north of the stable, clear of its open side.
          f.flock.x = S.stable.x - 2;
          f.flock.z = S.stable.z - 6.5;
          f.flock.yaw = Math.PI;
        }
        f.anchors[0].card = 'shepherds';
      } else {
        // Dec 26 – Jan 5: the shepherds are back with their flock; the magi travel by night.
        field(f, m, false, shepherds);
        const route = natRoute('magi');
        const lead = CAMEL_GAP * 2;
        const per = (route.length - lead) / c.sceneDays;
        legs(lead + per * day, lead + per * (day + 1), m, MAGI_LEGS, PACE.magi, legOut);
        magiCaravan(f, route, legOut.d, legOut.moving);
        anchor(f, 'magi', f.camels[0].x, f.camels[0].z);
      }
      break;
    }
    case 'epiphany': {
      innkeeper(f);
      field(f, m, false, shepherds);
      const hd = S.houseDoor;
      // Mary sits at the door of the house with the child; Joseph stands by.
      place(f.people.mary, hd.x, hd.z, Math.PI / 2, 'sit', 0, 0.45);
      place(f.people.joseph, hd.x - 0.3, hd.z + 1.35, Math.PI / 2 - 0.3, 'stand');
      place(f.donkey, STABLE.donkey.x, STABLE.donkey.z, Math.PI + 0.25, 'stand');
      f.baby = 'arms';
      const walked = m < MAGI_ARRIVE ? 0 : (m - MAGI_ARRIVE) * 60 * PACE.magi;
      const d = Math.min(magiToHouse.length, MAGI_HOUSE_START + walked);
      if (d < magiToHouse.length) magiCaravan(f, magiToHouse, d, walked > 0 ? PACE.magi : 0);
      else {
        // Arrived: camels rest behind; the magi kneel before the child with their gifts.
        const ids = MAGI;
        for (let i = 0; i < 3; i++) {
          const x = hd.x + 2.2;
          const z = hd.z + (i - 1) * 1.1;
          place(f.people[ids[i]], x, z, -Math.PI / 2, 'kneel', 0, 0, magiToHouse.length);
          place(f.camels[i], hd.x + 6.5 + (i % 2) * 0.8, hd.z - 2.5 + i * 2.2, -Math.PI / 2 + 0.3 * (i - 1), 'stand');
        }
        f.gifts = true;
      }
      anchor(f, 'epiphany', hd.x + 1.2, hd.z);
      break;
    }
  }
  return c;
}

/** Three magi riding three camels in a line, the first at `d`. */
function magiCaravan(f: NatFrame, route: NatRoute, d: number, speed: number) {
  const ids = MAGI;
  for (let i = 0; i < 3; i++) {
    const di = Math.max(0, d - i * CAMEL_GAP);
    route.at(di, tmp);
    side(tmp.x, tmp.z, tmp.yaw, (i % 2 ? 0.5 : -0.3));
    place(f.camels[i], tmp.x, tmp.z, tmp.yaw, speed > 0 ? 'walk' : 'stand', speed, 0, di);
    place(f.people[ids[i]], tmp.x, tmp.z, tmp.yaw, 'ride', speed, 2.3, di);
  }
}

/** Is it night by the story's clock (fires, sleeping, the host)? */
export const natNight = isNight;
