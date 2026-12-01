// 성탄 이야기 (the nativity story, Advent → Epiphany): who is where on every scene of the (fake) KST timeline —
// Gabriel and Mary (week 1), Joseph's dream at night and Mary's walk to Elizabeth by day (week 2), the journey with the
// donkey (week 3, monotonic progress, walking legs in real time, a camp fire at night), no room at the inn (week 4),
// the birth with the host of angels over the shepherds' field (Dec 24 from 18:00), the shepherds kneeling (Dec 25),
// the magi following the star (Dec 26 – Jan 5, monotonic, by night) and kneeling with their gifts (Jan 6); nothing
// before Advent or from Jan 7 (nothing built, no collider). Walks from the plaza reach Bethlehem, the field and
// Nazareth through the figures (no collider on them); tap and E open the scripture card with the right text; quality
// scales the sheep, the host and the shepherds; the animation freezes under a covering sheet; the daily word follows
// the nativity plan inside the window (pool outside); one push per scene per user at the right hour (pref off → none)
// plus the in-app toast; no console errors; the phone HUD stays clear. Screenshots: docs/screenshots/nat-*.png.
//   cd client && npm run build && (cd ../server && npm run build) && node scripts/nat-test.mjs
// Port: TEST_SERVER_PORT (default 5194; one server serving the built client).
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { check, clientDir, debug, dropDb, freshDb, join, launch, serverDir, shotDir, sleep, startServer, step, stopAll, summary, teleport, until, waitHttp } from './lib/harness.mjs';
import { overlaps } from './lib/tablet.mjs';

const PORT = Number(process.env.TEST_SERVER_PORT ?? 5194);
const BASE = `http://127.0.0.1:${PORT}/`;
const DB = freshDb('nat');
const DIST = resolve(clientDir, 'dist');
for (const f of [resolve(DIST, 'index.html'), resolve(serverDir, 'dist/server/src/index.js')]) {
  if (!existsSync(f)) {
    console.error(`missing ${f}: build first`);
    process.exit(1);
  }
}
const webpush = createRequire(resolve(serverDir, 'package.json'))('web-push');
const VAPID = webpush.generateVAPIDKeys(); // throwaway, test only
const B = { x: 90, z: 40 };

const BENIGN = /web-share|No available adapters|GPU stall|WebGL/i;
const errors = [];
const watch = (page, tag) => {
  page.on('pageerror', (e) => errors.push(`${tag}: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !BENIGN.test(m.text())) errors.push(`${tag}: ${m.text()}`);
  });
};

class Agent {
  constructor() {
    this.jar = new Map();
  }
  async json(method, path, body) {
    const res = await fetch(/^https?:/.test(path) ? path : BASE + path.replace(/^\//, ''), {
      method,
      redirect: 'manual',
      headers: { ...(this.jar.size ? { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const v = pair.slice(i + 1);
      if (v) this.jar.set(pair.slice(0, i), v);
      else this.jar.delete(pair.slice(0, i));
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* none */
    }
    return { status: res.status, data, location: res.headers.get('location') };
  }
  async login(hint, nickname) {
    let url = `${BASE}api/auth/google/start?hint=${hint}&remember=1`;
    for (let i = 0; i < 6; i++) {
      const r = await this.json('GET', url);
      if (!r.location || !r.location.includes('/api/')) break;
      url = new URL(r.location, url).toString();
    }
    await this.json('POST', '/api/me/nickname', { nickname, agree: true });
    return this;
  }
}
function fakeSub(tag) {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  return { endpoint: `https://push.test/${tag}/${randomBytes(4).toString('hex')}`, keys: { p256dh: raw.toString('base64url'), auth: randomBytes(16).toString('base64url') } };
}

const frames = async (p, n = 12) => {
  const f0 = (await debug(p)).frame;
  await until(p, (f) => window.__WORLDS_DEBUG__.frame >= f, f0 + n, 30000);
};
const nat = async (p) => (await debug(p)).wx.nativity;
const story = (p, iso, shepherds = 3) => p.evaluate(([v, s]) => window.__WORLDS_TEST__.natAt(v, s), [iso, shepherds]);
const at = async (p, iso, h) => {
  await p.evaluate((v) => window.__WORLDS_TEST__.weatherDate(v), iso);
  if (h !== undefined) await p.evaluate((v) => window.__WORLDS_TEST__.timeOfDay(v), h);
  await frames(p, 6);
};
const quality = (p, q) =>
  p.evaluate((v) => {
    localStorage.setItem('worlds.graphics.quality', v);
    window.dispatchEvent(new CustomEvent('worlds:graphics', { detail: v }));
  }, q);
const placeNow = async (p) => {
  await frames(p, 6);
  return (await debug(p)).wx.nat.place;
};
const simWalk = (p, x, z, stop = 1.2) => p.evaluate(([a, b, s]) => window.__WORLDS_TEST__.simWalk(a, b, s, 6000), [x, z, stop]);
/** Frame a story moment: the camera looks at `target` from `yaw` (0: from +z), our own avatar hidden. */
const frame = async (p, target, yaw, pitch, dist) => {
  await teleport(p, target);
  await p.evaluate(() => window.__WORLDS_TEST__.selfVisible(false));
  await p.evaluate(([a, b]) => window.__WORLDS_TEST__.view(a, b, -20), [yaw, pitch]);
  await p.evaluate(([a, b, c]) => window.__WORLDS_TEST__.view(a, b, c), [yaw, pitch, dist - 3.5]);
};
const shot = async (p, name) => {
  await frames(p, 10);
  await sleep(700);
  await p.screenshot({ path: resolve(shotDir, `nat-${name}.png`) });
};
const dayIso = (d) => new Date(Date.UTC(2026, 10, 1) + d * 86_400_000).toISOString().slice(0, 10);

let browser;
try {
  step('server');
  startServer(PORT, DB, {
    SERVE_CLIENT: '1',
    WORLDS_CLIENT_DIST: DIST,
    MAX_CONN_PER_IP: '60',
    WORLDS_AUTH_MOCK: '1',
    AUTH_RATE_LIMIT: '300',
    WORLDS_PUSH_MOCK: '1',
    VAPID_PUBLIC_KEY: VAPID.publicKey,
    VAPID_PRIVATE_KEY: VAPID.privateKey,
    VAPID_SUBJECT: 'mailto:test@example.invalid',
  });
  await waitHttp(`${BASE}health`);
  await fetch(`${BASE}api/test/weather`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'clear', tempC: -2, wind: 1, cloud: 0.05 }) });
  browser = await launch();

  const dctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const D = await dctx.newPage();
  watch(D, 'desktop');
  await join(D, BASE, '성탄이야기', '?test=1&shadows=1&time=12:00&noguide=1');
  await D.evaluate(() => window.__WORLDS_TEST__.weatherSnap());
  // Put today's letter away so it never covers a picture.
  await until(D, () => ['waiting', 'opened'].includes(window.__WORLDS_DEBUG__.m3.letter), null, 30000).catch(() => undefined);
  if ((await debug(D)).m3.letter === 'waiting') {
    await D.click('#letter-btn').catch(() => undefined);
    await sleep(600);
    await D.keyboard.press('Escape');
  }

  // ------------------------------------------------------------------ scenes (pure, by the KST clock)
  step('scenes');
  const on = (s, ...ids) => ids.every((id) => s.people[id].on);
  const off = (s, ...ids) => ids.every((id) => !s.people[id].on);
  const S = async (iso) => story(D, iso);
  let s = await S('2026-11-28T12:00');
  check('before Advent (Nov 28): no scene', !s.on && s.scene === null, JSON.stringify(s.scene));
  s = await S('2026-11-29T10:00');
  check('week 1: Gabriel before Mary at Nazareth (kneeling)', s.scene === 'annunciation' && s.angel.on && s.people.mary.pose === 'kneel' && off(s, 'joseph', 'innkeeper'), JSON.stringify({ scene: s.scene, angel: s.angel, mary: s.people.mary }));
  s = await S('2026-12-05T03:00');
  check('week 1 night: Gabriel still with Mary', s.scene === 'annunciation' && s.angel.on);
  s = await S('2026-12-06T23:00');
  check('week 2 night: Joseph asleep, the angel above him, Mary camping by a fire', s.scene === 'visitation' && s.people.joseph.pose === 'sleep' && s.angel.on && s.angel.y > 1.5 && s.fires === 1 && s.people.mary.on, JSON.stringify({ j: s.people.joseph, a: s.angel, f: s.fires }));
  s = await S('2026-12-06T12:00');
  check('week 2 day: Mary on the road to Elizabeth, Elizabeth at her door, no angel', s.people.mary.dist > 0 && on(s, 'elizabeth', 'joseph') && !s.angel.on && s.people.joseph.pose === 'stand');
  s = await S('2026-12-10T12:00');
  const ED = (await D.evaluate(() => window.__WORLDS_TEST__.natLayout())).spots.elizabethDoor;
  check('week 2 (day 5): Mary stays with Elizabeth', on(s, 'mary', 'elizabeth') && Math.hypot(s.people.mary.x - ED.x, s.people.mary.z - ED.z) < 2.5, JSON.stringify(s.people.mary));
  s = await S('2026-12-13T12:00');
  check('week 3: Mary rides the donkey, Joseph leads it', s.scene === 'journey' && s.people.mary.pose === 'ride' && s.donkey.on && on(s, 'joseph') && !s.angel.on);
  s = await S('2026-12-20T12:00');
  check('week 4 (first day, noon): at the inn door, the innkeeper there', s.scene === 'noroom' && on(s, 'innkeeper', 'mary', 'joseph') && s.baby === 'none' && Math.hypot(s.people.joseph.x - (B.x - 3), s.people.joseph.z - (B.z - 8)) < 2.5, JSON.stringify(s.people.joseph));
  s = await S('2026-12-22T12:00');
  check('week 4 (later days): in the stable, no baby yet', s.scene === 'noroom' && s.people.mary.x > B.x + 5 && s.baby === 'none' && s.donkey.on);
  // The baby: never before Dec 24 18:00.
  s = await S('2026-12-24T17:59');
  check('Dec 24 17:59: no baby, no host', s.scene === 'noroom' && s.baby === 'none' && !s.host);
  s = await S('2026-12-24T18:00');
  check('Dec 24 18:00: the baby in the manger, the star over the stable, the host over the field, shepherds looking up', s.scene === 'birth' && s.baby === 'manger' && s.beam && s.host && on(s, 'shep0', 'shep1', 'shep2') && s.people.shep0.pose === 'stand' && s.flock);
  s = await S('2026-12-25T00:30');
  check('Dec 25 00:30: the host still there', s.scene === 'shepherds' && s.host);
  const walking = await S('2026-12-25T01:00');
  check('Dec 25 01:00: the shepherds set off (with haste)', !walking.host && ['shep0', 'shep1', 'shep2'].some((id) => walking.people[id].on), JSON.stringify(walking.people.shep0));
  s = await S('2026-12-25T10:00');
  check('Dec 25: the shepherds kneel at the manger, the flock outside', ['shep0', 'shep1', 'shep2'].every((id) => s.people[id].pose === 'kneel' && s.people[id].x > B.x + 3) && s.flock && !s.host && s.anchors.some((a) => a.card === 'shepherds'), JSON.stringify(s.people.shep0));
  s = await S('2026-12-26T21:00');
  check('Dec 26: the magi on camels in the far east, following the star', s.scene === 'magi' && s.camels.every((c) => c.on) && ['magus0', 'magus1', 'magus2'].every((id) => s.people[id].pose === 'ride') && s.camels[0].x > 180 && s.baby === 'manger');
  s = await S('2027-01-05T23:59');
  check('Jan 5 23:59: not arrived yet (no kneeling, no gifts)', s.scene === 'magi' && !s.gifts && s.people.magus0.pose === 'ride');
  s = await S('2027-01-06T06:59');
  check('Jan 6 before 07:00: at the edge of Bethlehem', s.scene === 'epiphany' && !s.gifts && s.people.magus0.pose === 'ride');
  s = await S('2027-01-06T12:00');
  check('Jan 6: the magi kneel before the child (in Mary\'s arms, at the house) with their gifts', s.scene === 'epiphany' && s.gifts && s.baby === 'arms' && ['magus0', 'magus1', 'magus2'].every((id) => s.people[id].pose === 'kneel') && s.people.mary.x < B.x - 3, JSON.stringify(s.people.magus0));
  s = await S('2027-01-07T00:00');
  check('Jan 7: no scene', !s.on);
  // Another year: 2028 (Dec 24 is a Sunday, week 4 is one day) and 2027 (Nov 28).
  s = await S('2028-12-02T12:00');
  check('2028: nothing on Dec 2', !s.on);
  s = await S('2028-12-03T12:00');
  check('2028: annunciation from Dec 3', s.scene === 'annunciation');
  s = await S('2028-12-24T12:00');
  check('2028: Dec 24 noon is week 4 (at the inn)', s.scene === 'noroom' && on(s, 'innkeeper') && s.baby === 'none');
  s = await S('2028-12-24T20:00');
  check('2028: Dec 24 evening, the birth', s.scene === 'birth' && s.baby === 'manger');
  s = await S('2027-11-28T08:00');
  check('2027: annunciation from Nov 28', s.scene === 'annunciation');

  // Angels and the baby over the whole window (03:00, 12:00, 21:00 every day).
  const bad = [];
  for (let d = 20; d <= 70; d++) {
    const date = dayIso(d);
    for (const hh of ['03', '12', '21']) {
      const iso = `${date}T${hh}:00`;
      const x = await S(iso);
      const night = hh !== '12';
      const ms = Date.parse(`${iso}:00+09:00`);
      const eve = Date.parse('2026-12-24T18:00:00+09:00');
      const hostEnd = Date.parse('2026-12-25T01:00:00+09:00');
      const wantAngel = x.scene === 'annunciation' || (x.scene === 'visitation' && night);
      const wantHost = ms >= eve && ms < hostEnd;
      const wantBaby = !x.on ? 'none' : ms < eve ? 'none' : x.scene === 'epiphany' ? 'arms' : 'manger';
      if (x.angel.on !== wantAngel) bad.push(`${iso} angel ${x.angel.on}`);
      if (x.host !== wantHost) bad.push(`${iso} host ${x.host}`);
      if (x.baby !== wantBaby) bad.push(`${iso} baby ${x.baby}`);
    }
  }
  check('angels only at their times (Gabriel week 1, the dream at night in week 2, the host Dec 24 18:00 – Dec 25 01:00); the baby only from Dec 24 18:00', bad.length === 0, bad.slice(0, 6).join(', '));

  // ------------------------------------------------------------------ monotonic progress
  step('progress');
  const layout = await D.evaluate(() => window.__WORLDS_TEST__.natLayout());
  const len = (id) => layout.routes.find((r) => r.id === id).length;
  const times = ['06:00', '08:59', '09:00', '09:05', '11:00', '12:00', '14:00', '16:00', '16:30', '17:30', '21:00', '23:59'];
  let prev = -1;
  let mono = true;
  let trace = [];
  for (let d = 0; d < 7; d++) {
    const date = dayIso(42 + d); // Dec 13..19
    for (const t of times) {
      const x = await S(`${date}T${t}`);
      const dist = x.donkey.dist;
      trace.push(+dist.toFixed(1));
      if (!(dist >= prev - 1e-6)) mono = false;
      prev = dist;
    }
  }
  check('week 3: the donkey only moves forward along the road, day by day', mono && trace[0] < 1 && Math.abs(prev - len('journey')) < 0.5, trace.join(' '));
  const d1 = await S('2026-12-15T23:00');
  const d2 = await S('2026-12-16T23:00');
  check('week 3: a camp fire at night beside the road', d1.fires === 1 && d2.fires === 1 && d2.donkey.dist > d1.donkey.dist + 5, `${d1.donkey.dist} → ${d2.donkey.dist}`);
  // Walking in real time when observed: a leg at 09:00 moves at a slow walking pace.
  await D.evaluate(() => window.__WORLDS_TEST__.weatherDate('2026-12-15T09:00'));
  await frames(D, 6);
  const w0 = await nat(D);
  const t0 = Date.now();
  await sleep(1500);
  // The debug snapshot is published every few frames: wait for fresh ones (slow software GL).
  await frames(D, 6);
  const w1 = await nat(D);
  const moved = w1.donkey.dist - w0.donkey.dist;
  const pace = moved / ((Date.now() - t0) / 1000);
  check('week 3: they walk slowly in real time (a leg under way: walking pose, ~0.6 m/s)', w0.people.joseph.pose === 'walk' && w0.donkey.speed === 0.6 && moved > 0.3 && pace < 1.2, `${moved.toFixed(2)} m, ${pace.toFixed(2)} m/s, ${w0.people.joseph.pose}`);
  prev = -1;
  mono = true;
  trace = [];
  for (let d = 0; d < 11; d++) {
    const date = dayIso(55 + d); // Dec 26..Jan 5
    for (const t of ['06:00', '12:00', '18:30', '18:31', '20:00', '21:30', '23:30', '23:59']) {
      const x = await S(`${date}T${t}`);
      trace.push(+x.camels[0].dist.toFixed(1));
      if (!(x.camels[0].dist >= prev - 1e-6)) mono = false;
      prev = x.camels[0].dist;
      if (t === '12:00' && x.camels[0].speed > 0) mono = false; // they rest by day
    }
  }
  check('Dec 26 – Jan 5: the magi move only forward, by night (resting by day), reaching Bethlehem by Jan 5', mono && Math.abs(prev - len('magi')) < 0.5, trace.filter((_, i) => i % 4 === 0).join(' '));
  const firstX = (await S('2026-12-26T12:00')).camels[0].x;
  const lastX = (await S('2027-01-05T23:59')).camels[0].x;
  check('the magi come from the far east toward Bethlehem', firstX > 200 && lastX < 110, `${firstX} → ${lastX}`);

  // ------------------------------------------------------------------ rendered: nothing outside the window
  step('window');
  const coll0 = await D.evaluate(() => window.__WORLDS_DEBUG__.wx.xmas.colliders);
  await at(D, '2026-11-28T12:00', 12);
  let n = await nat(D);
  const collOut = (await debug(D)).wx.xmas.colliders;
  check('before Advent: nothing built, no collider', !n.built && !n.on && n.colliders === 0, JSON.stringify({ built: n.built, colliders: n.colliders }));
  await at(D, '2026-12-01T12:00', 12);
  n = await nat(D);
  const collIn = (await debug(D)).wx.xmas.colliders;
  check('in season: built, houses and well have colliders', n.built && n.on && n.colliders > 5 && collIn - collOut === n.colliders + 2, JSON.stringify({ colliders: n.colliders, collIn, collOut, coll0 }));
  await at(D, '2027-01-07T12:00', 12);
  n = await nat(D);
  check('from Jan 7: everything removed (no collider left)', !n.built && n.colliders === 0 && (await debug(D)).wx.xmas.colliders === collOut, JSON.stringify({ built: n.built, total: (await debug(D)).wx.xmas.colliders, collOut }));
  await teleport(D, { x: B.x + 14, z: B.z + 10 });
  await at(D, '2026-12-24T21:00', 21);
  n = await nat(D);
  check('Dec 24 21:00 rendered: baby, beam, host, sheep, fire', n.on && n.scene === 'birth' && n.baby === 'manger' && n.beam && n.host > 0 && n.sheep > 0 && n.fires === 1, JSON.stringify({ scene: n.scene, baby: n.baby, host: n.host, sheep: n.sheep }));

  // ------------------------------------------------------------------ walks: figures never block
  step('walks');
  await at(D, '2026-12-25T10:00', 10);
  await D.evaluate(() => window.__WORLDS_TEST__.selfVisible(true));
  await teleport(D, { x: 0, z: 8 });
  const plazaRoute = layout.routes.find((r) => r.id === 'plaza').points;
  let walkOk = true;
  const legsLog = [];
  for (const [x, z] of plazaRoute) {
    const r = await simWalk(D, x, z);
    legsLog.push(`${x},${z}:${r.reached ? 'ok' : `left ${r.left}`}`);
    if (!r.reached) walkOk = false;
  }
  let r = await simWalk(D, B.x + 1, B.z + 1);
  walkOk &&= r.reached;
  check('walk: plaza → Bethlehem (along the path)', walkOk && (await placeNow(D)) === '베들레헴', legsLog.join(' | '));
  // Straight through the kneeling shepherds and up to Mary at the manger.
  s = await S('2026-12-25T10:00');
  r = await simWalk(D, B.x + 4.2, B.z + 2.5, 0.3);
  const r2 = await simWalk(D, s.people.mary.x, s.people.mary.z, 0.25);
  check('walk: through the kneeling shepherds to where Mary is (no collider on any figure)', r.reached && r2.reached && r2.stray < 0.3, JSON.stringify({ r, r2 }));
  // To the shepherds' field and back, then north to Nazareth along the road.
  const field = layout.sites.find((x) => x.id === 'field');
  walkOk = true;
  for (const [x, z] of [[B.x + 3.5, B.z + 6.5], [104, 47.5], [114, 51], [field.x - 3, field.z - 2]]) {
    r = await simWalk(D, x, z);
    walkOk &&= r.reached;
  }
  r = await simWalk(D, field.x, field.z);
  check('walk: Bethlehem → the shepherds\' field', walkOk && r.reached && (await placeNow(D)) === '목자들의 들판', JSON.stringify(r));
  walkOk = true;
  const back = [[field.x - 3, field.z - 2], [114, 51], [104, 46], [107, 38], [99, 31], [92, 26]];
  for (const [x, z] of back) {
    r = await simWalk(D, x, z);
    walkOk &&= r.reached;
  }
  const road = [...layout.routes.find((x) => x.id === 'journey').points].reverse();
  for (const [x, z] of road) {
    r = await simWalk(D, x, z);
    walkOk &&= r.reached;
  }
  const naz = layout.sites.find((x) => x.id === 'nazareth');
  r = await simWalk(D, naz.x, naz.z + 2);
  check('walk: Bethlehem → Nazareth along the road', walkOk && r.reached && (await placeNow(D)) === '나사렛', JSON.stringify(r));
  // Elizabeth's house on the hill (from Bethlehem's west side).
  await teleport(D, { x: 80, z: 31 });
  walkOk = true;
  for (const [x, z] of [[76, 46], [80, 62], [89, 72], [95, 76.8]]) {
    r = await simWalk(D, x, z);
    walkOk &&= r.reached;
  }
  check('walk: Bethlehem → Elizabeth\'s house', walkOk && (await placeNow(D)) === '엘리사벳의 집', JSON.stringify(r));

  // ------------------------------------------------------------------ the scripture card
  step('card');
  await at(D, '2026-12-24T21:00', 21);
  await D.evaluate(() => window.__WORLDS_TEST__.selfVisible(true));
  await teleport(D, { x: B.x + 1, z: B.z + 2.5 });
  await D.evaluate(() => window.__WORLDS_TEST__.view(-Math.PI / 2, 0.25));
  await frames(D, 8);
  const api = await (await fetch(`${BASE}api/nativity/scene?id=birth`)).json();
  const pt = await D.evaluate(() => window.__WORLDS_TEST__.natScreen('birth'));
  await D.mouse.click(pt.x, pt.y);
  await until(D, () => window.__WORLDS_DEBUG__.wx.nat.cardOpen, null, 8000).catch(() => undefined);
  let card = (await debug(D)).wx.nat.card;
  const sheetText = await D.evaluate(() => document.querySelector('.nativity-card')?.textContent ?? '');
  check('tap the stable: the birth card (누가복음 2:7, 개역한글판) with the Bible text', card?.verses?.[0]?.ref === '누가복음 2:7' && /구유/.test(card.verses[0].text) && card.verses[0].text === api.verses[0].text && sheetText.includes('개역한글판') && sheetText.includes('누가복음 2:7'), JSON.stringify(card));
  await shot(D, 'card');
  await D.keyboard.press('Escape');
  await frames(D, 4);
  // E beside the shepherds' fire: the angels' card.
  await teleport(D, { x: field.x - 1.5, z: field.z + 2.5 });
  await frames(D, 6);
  const act = (await debug(D)).wx.nat.action;
  await D.keyboard.press('e');
  await until(D, () => window.__WORLDS_DEBUG__.wx.nat.cardOpen, null, 8000).catch(() => undefined);
  card = (await debug(D)).wx.nat.card;
  check('E by the shepherds\' fire: the angels\' card (누가복음 2:10-11, 2:13-14)', /말씀 보기/.test(act) && card?.verses?.map((v) => v.ref).join(',') === '누가복음 2:10-11,누가복음 2:13-14' && /구주가 나셨으니/.test(card.verses[0].text), JSON.stringify({ act, card }));
  await D.keyboard.press('Escape');
  // Every card id answers with Bible text; a bad id is refused.
  const ids = ['annunciation', 'dream', 'visitation', 'journey', 'noroom', 'birth', 'angels', 'shepherds', 'magi', 'epiphany'];
  const cards = await Promise.all(ids.map(async (id) => (await fetch(`${BASE}api/nativity/scene?id=${id}`)).json()));
  check('every scene card has its reference and text', cards.every((c, i) => c.id === ids[i] && c.verses.length > 0 && c.verses.every((v) => v.text.length > 10) && c.translation === '개역한글판'), JSON.stringify(cards.map((c) => c.verses?.map((v) => v.ref))));
  check('an unknown card id is refused', (await fetch(`${BASE}api/nativity/scene?id=nope`)).status === 400);

  // ------------------------------------------------------------------ quality
  step('quality');
  await teleport(D, { x: field.x - 4, z: field.z - 6 });
  const q = {};
  for (const level of ['saver', 'normal', 'sharp']) {
    await quality(D, level);
    await frames(D, 6);
    const x = await nat(D);
    q[level] = { sheep: x.sheep, host: x.host, shepherds: ['shep0', 'shep1', 'shep2'].filter((id) => x.people[id].on).length };
  }
  check('quality: sheep 6 / 9 / 12, host 4 / 6 / 9, shepherds 2 / 3 / 3', q.saver.sheep === 6 && q.normal.sheep === 9 && q.sharp.sheep === 12 && q.saver.host === 4 && q.normal.host === 6 && q.sharp.host === 9 && q.saver.shepherds === 2 && q.sharp.shepherds === 3, JSON.stringify(q));
  const calls = (await debug(D)).renderer.calls;
  check('draw calls stay modest at the field (sharp)', calls < 400, `${calls}`);

  // ------------------------------------------------------------------ screenshots
  step('screenshots');
  const pose = async (iso, h, target, yaw, pitch, dist, name) => {
    await at(D, iso, h);
    await D.evaluate(() => window.__WORLDS_TEST__.weatherSnap());
    await frame(D, target, yaw, pitch, dist);
    await shot(D, name);
  };
  await pose('2026-12-01T10:00', 10, { x: 86.6, z: -77.6 }, -0.95, 0.14, 7, 'annunciation');
  const j = await S('2026-12-16T16:30');
  await pose('2026-12-16T16:30', 17.1, { x: j.donkey.x, z: j.donkey.z + 0.5 }, 1.25, 0.12, 6.5, 'journey-dusk');
  await pose('2026-12-24T21:00', 21, { x: 96.6, z: 42.6 }, -1.75, 0.18, 7.5, 'stable-night');
  await pose('2026-12-24T21:00', 21, { x: 123, z: 57 }, 3.3, 0.1, 9.5, 'angels-field');
  await pose('2026-12-25T10:00', 10, { x: 95.8, z: 42.5 }, -1.75, 0.42, 9.5, 'shepherds-kneel');
  const m = await S('2026-12-29T21:30');
  await pose('2026-12-29T21:30', 21.5, { x: m.camels[1].x, z: m.camels[1].z }, 1.35, 0.1, 9, 'magi-night');
  await pose('2027-01-06T11:00', 11, { x: 86.4, z: 45.5 }, 3.35, 0.3, 7.5, 'magi-kneel');
  await D.evaluate(() => window.__WORLDS_TEST__.selfVisible(true));

  // ------------------------------------------------------------------ daily word follows the story
  step('daily word');
  const word = async (date) => (await (await fetch(`${BASE}api/test/word?date=${date}`)).json());
  const wbad = [];
  for (let d = 15; d <= 75; d++) {
    const date = dayIso(d);
    const w = await word(date);
    const inWindow = date >= '2026-11-29' && date <= '2027-01-06';
    if (inWindow && (!w.nativityRef || w.word.ref !== w.nativityRef)) wbad.push(`${date} ${w.word?.ref} vs ${w.nativityRef}`);
    if (!inWindow && w.nativityRef !== null) wbad.push(`${date} outside but ${w.nativityRef}`);
    if (!w.word?.text) wbad.push(`${date} no text`);
  }
  check('every day of the window reads the nativity plan (valid references, text present); outside, the curated pool', wbad.length === 0, wbad.slice(0, 5).join(', '));
  const fixed = { '2026-11-29': '이사야 7:14', '2026-12-24': '누가복음 2:6-7', '2026-12-25': '누가복음 2:10-11', '2027-01-06': '마태복음 2:11', '2028-12-24': '누가복음 2:6-7', '2028-12-03': '이사야 7:14' };
  const got = {};
  for (const date of Object.keys(fixed)) got[date] = (await word(date)).word.ref;
  check('plan anchors: Advent Sunday 이사야 7:14, Dec 24 누가복음 2:6-7, Christmas 누가복음 2:10-11, Epiphany 마태복음 2:11 (2026 and 2028)', Object.entries(fixed).every(([k, v]) => got[k] === v), JSON.stringify(got));
  const out1 = await word('2026-11-28');
  const out2 = await word('2027-01-07');
  check('outside the window: the curated pool again', out1.nativityRef === null && out2.nativityRef === null && !!out1.word.ref && !!out2.word.ref);

  // ------------------------------------------------------------------ push: once per scene, at its hour, pref off → none
  step('push');
  const ctl = new Agent();
  const sent = async () => (await ctl.json('GET', '/api/test/push/sent')).data.deliveries.filter((x) => x.payload.kind === 'nativity');
  const clock = (iso) => ctl.json('POST', '/api/test/push/clock', { now: Date.parse(`${iso}:00+09:00`) });
  const tick = async () => (await ctl.json('POST', '/api/test/push/tick', {})).data;
  const ua = await new Agent().login('nat-a', '성탄알림가');
  const ub = await new Agent().login('nat-b', '성탄알림나');
  await ua.json('POST', '/api/push/subscribe', { subscription: fakeSub('a') });
  await ub.json('POST', '/api/push/subscribe', { subscription: fakeSub('b') });
  const prefA = (await ua.json('GET', '/api/push/prefs')).data;
  await ub.json('PUT', '/api/push/prefs', { nativity: false });
  check('pref 🌟 성탄 이야기 알림 defaults on', prefA.nativity === true);
  await clock('2026-12-13T07:59');
  await tick();
  check('07:59 on the journey Sunday: nothing yet', (await sent()).length === 0);
  await clock('2026-12-13T08:00');
  await tick();
  await tick();
  let list = await sent();
  check('08:00: one notice to the opted-in user only ("🫏 … 길을 떠났어요")', list.length === 1 && /베들레헴으로 길을 떠났어요/.test(list[0].payload.title) && list[0].userId !== undefined, JSON.stringify(list.map((x) => x.payload.title)));
  const toast = await until(D, () => /길을 떠났어요/.test(document.getElementById('toast')?.textContent ?? ''), null, 8000).then(() => true, () => false);
  check('online players see the in-app toast', toast);
  await clock('2026-12-13T15:00');
  await tick();
  check('the same scene never twice', (await sent()).length === 1);
  await clock('2026-12-24T18:30');
  await tick();
  check('Dec 24 18:30: the birth notice waits for 19:00', (await sent()).length === 1);
  await clock('2026-12-24T19:00');
  await tick();
  list = await sent();
  check('Dec 24 19:00: "👶 오늘 밤, 구주가 나셨어요"', list.length === 2 && list[1].payload.title === '👶 오늘 밤, 구주가 나셨어요', JSON.stringify(list.map((x) => x.payload.title)));
  await clock('2026-12-24T23:30');
  await tick();
  await clock('2026-12-26T07:00');
  await tick();
  check('no late or early notices (23:30, 07:00)', (await sent()).length === 2);
  await clock('2026-12-26T08:00');
  await tick();
  list = await sent();
  check('Dec 26 08:00: the magi set out ("🐫 …")', list.length === 3 && /^🐫/.test(list[2].payload.title));
  check('pref off: never a notice', list.every((x) => x.userId === list[0].userId));
  const texts = JSON.stringify(list.map((x) => x.payload));
  check('notices hold fixed text only (no names, no ids)', !texts.includes('성탄알림') && !/"\d{2,}"/.test(texts));

  // ------------------------------------------------------------------ phone portrait
  step('phone');
  const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const P = await pctx.newPage();
  watch(P, 'phone');
  await join(P, BASE, '폰성탄', '?test=1&shadows=0&time=20:30&noguide=1');
  await P.evaluate(() => window.__WORLDS_TEST__.weatherSnap());
  await at(P, '2026-12-24T20:30', 20.5);
  await teleport(P, { x: B.x + 2.5, z: B.z + 2.2 });
  await P.evaluate(() => window.__WORLDS_TEST__.view(-1.6, 0.22, 2));
  await frames(P, 10);
  await sleep(600);
  await P.screenshot({ path: resolve(shotDir, 'nat-phone-portrait.png') });
  const hud = await P.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el || el.hidden || getComputedStyle(el).display === 'none') return null;
      const r = el.getBoundingClientRect();
      return r.width > 0 ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
    };
    return { vw: innerWidth, docW: document.documentElement.scrollWidth, place: box('.place-card'), clock: box('.clock-card'), tools: box('#tools'), action: box('#action-btn'), stick: box('#stick-base'), emote: box('#emote-btn'), camera: box('#camera-btn') };
  });
  const pn = (await debug(P)).wx.nat;
  check('phone: at the stable the action button shows, the place is 베들레헴', /말씀 보기/.test(pn.action) && pn.place === '베들레헴', JSON.stringify(pn));
  const clear = !overlaps(hud.clock, hud.place) && !overlaps(hud.clock, hud.tools) && !overlaps(hud.action, hud.tools) && !overlaps(hud.action, hud.place) && !overlaps(hud.action, hud.emote) && !overlaps(hud.action, hud.camera) && !overlaps(hud.action, hud.stick) && hud.docW <= hud.vw;
  check('phone portrait: HUD clear (no overlap, no sideways scroll)', clear, JSON.stringify(hud));
  // Render on demand: under a covering sheet the story's animation freezes.
  await P.evaluate(() => window.__WORLDS_TEST__.openSettings('menu'));
  await until(P, () => window.__WORLDS_DEBUG__.wx.covered, null, 8000).catch(() => undefined);
  const a0 = (await nat(P)).anim;
  await sleep(1500);
  const a1 = (await nat(P)).anim;
  check('under a covering sheet the story animation is paused', (await debug(P)).wx.covered && a0 === a1, `${a0} → ${a1}`);
  await P.keyboard.press('Escape');

  step('errors');
  check('no console errors', errors.length === 0, errors.slice(0, 5).join(' | '));
} catch (err) {
  console.error(err);
  check('suite ran to the end', false, String(err?.stack ?? err));
} finally {
  await browser?.close().catch(() => undefined);
  await stopAll();
  dropDb(DB);
}
summary();
