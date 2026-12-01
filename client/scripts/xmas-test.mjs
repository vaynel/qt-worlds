// 대림절과 성탄 (Advent → Epiphany): the timeline by the (fake) KST date — none before the 1st Sunday of
// Advent, Advent weeks 1–4 with that many wreath candles, Christmas from Dec 24 18:00 through Dec 25 (all five
// candles, bright topper, the star at its peak), the afterglow to Jan 6, nothing from Jan 7 — computed for other
// years too; the Star of Bethlehem only at night and veiled by cloud and fog; bulb counts follow ⚙ 🎨 화면 quality;
// the animation freezes under a covering sheet; no colliders on the paths (a walk along each path from the plaza
// reaches every landmark), the tree and wreath colliders exist, the walk to the basin and the letter are
// unaffected; no console errors; the phone HUD stays clear. Screenshots: docs/screenshots/xmas-*.png.
//   cd client && npm run build && (cd ../server && npm run build) && node scripts/xmas-test.mjs
// Port: TEST_SERVER_PORT (default 5197; one server serving the built client).
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { check, clientDir, debug, dropDb, freshDb, join, launch, serverDir, shotDir, sleep, startServer, step, stopAll, summary, teleport, until, waitHttp } from './lib/harness.mjs';
import { overlaps } from './lib/tablet.mjs';

const PORT = Number(process.env.TEST_SERVER_PORT ?? 5197);
const BASE = `http://127.0.0.1:${PORT}/`;
const DB = freshDb('xmas');
const DIST = resolve(clientDir, 'dist');
for (const f of [resolve(DIST, 'index.html'), resolve(serverDir, 'dist/server/src/index.js')]) {
  if (!existsSync(f)) {
    console.error(`missing ${f}: build first`);
    process.exit(1);
  }
}

const BENIGN = /web-share|No available adapters|GPU stall|WebGL/i;
const errors = [];
const watch = (page, tag) => {
  page.on('pageerror', (e) => errors.push(`${tag}: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !BENIGN.test(m.text())) errors.push(`${tag}: ${m.text()}`);
  });
};
const setWeather = async (body) => {
  const r = await fetch(`${BASE}api/test/weather`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
};
const frames = async (p, n = 12) => {
  const f0 = (await debug(p)).frame;
  await until(p, (f) => window.__WORLDS_DEBUG__.frame >= f, f0 + n, 30000);
};
const xm = async (p) => (await debug(p)).wx.xmas;
const kindIs = (p, k) => until(p, (kind) => window.__WORLDS_DEBUG__?.wx?.kind === kind && !window.__WORLDS_DEBUG__.wx.stale, k, 15000);
const settle = async (p) => {
  await p.evaluate(() => window.__WORLDS_TEST__.weatherSnap());
  await frames(p);
};
const at = async (p, iso) => {
  await p.evaluate((v) => window.__WORLDS_TEST__.weatherDate(v), iso);
  await frames(p, 6);
  return xm(p);
};
const hours = async (p, h) => {
  await p.evaluate((v) => window.__WORLDS_TEST__.timeOfDay(v), h);
  await frames(p, 6);
};
const quality = (p, q) =>
  p.evaluate((v) => {
    localStorage.setItem('worlds.graphics.quality', v);
    window.dispatchEvent(new CustomEvent('worlds:graphics', { detail: v }));
  }, q);
/** Stand at `from` facing `to`, camera behind (pitch, zoom delta). */
const look = async (p, from, to, pitch, zoom) => {
  await teleport(p, from);
  await p.evaluate(([a, b, c]) => window.__WORLDS_TEST__.view(a, b, c), [Math.atan2(-(to.x - from.x), -(to.z - from.z)), pitch, zoom]);
};
const view = (p, yaw, pitch, zoom) => p.evaluate(([a, b, c]) => window.__WORLDS_TEST__.view(a, b, c), [yaw, pitch, zoom]);
const shot = async (p, name) => {
  await frames(p, 8);
  await sleep(600);
  await p.screenshot({ path: resolve(shotDir, `xmas-${name}.png`) });
};

let browser;
try {
  step('server');
  startServer(PORT, DB, { SERVE_CLIENT: '1', WORLDS_CLIENT_DIST: DIST, MAX_CONN_PER_IP: '60' });
  await waitHttp(`${BASE}health`);
  browser = await launch();
  await setWeather({ kind: 'clear', tempC: -2, wind: 1 });

  const dctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const D = await dctx.newPage();
  watch(D, 'desktop');
  await join(D, BASE, '성탄', '?test=1&shadows=1&time=20:00&noguide=1');
  await kindIs(D, 'clear');
  await settle(D);

  // ------------------------------------------------------------------ timeline
  step('timeline');
  const T = [
    ['2026-11-28T20:00', 'none', 0, 0],
    ['2026-11-29T20:00', 'advent', 1, 1],
    ['2026-12-05T20:00', 'advent', 1, 1],
    ['2026-12-06T20:00', 'advent', 2, 2],
    ['2026-12-13T20:00', 'advent', 3, 3],
    ['2026-12-20T20:00', 'advent', 4, 4],
    ['2026-12-24T12:00', 'advent', 4, 4],
    ['2026-12-24T20:00', 'christmas', 0, 5],
    ['2026-12-25T12:00', 'christmas', 0, 5],
    ['2026-12-25T23:30', 'christmas', 0, 5],
    ['2026-12-26T09:00', 'afterglow', 0, 5],
    ['2026-12-30T20:00', 'afterglow', 0, 5],
    ['2027-01-06T20:00', 'afterglow', 0, 5],
    ['2027-01-07T20:00', 'none', 0, 0],
    // Other years: 2027 starts Nov 28; 2028 (Dec 24 is a Sunday) starts Dec 3; 2022 (Dec 25 a Sunday) Nov 27.
    ['2027-11-27T20:00', 'none', 0, 0],
    ['2027-11-28T20:00', 'advent', 1, 1],
    ['2027-12-19T20:00', 'advent', 4, 4],
    ['2028-12-02T20:00', 'none', 0, 0],
    ['2028-12-03T20:00', 'advent', 1, 1],
    ['2028-12-24T10:00', 'advent', 4, 4],
    ['2022-11-26T20:00', 'none', 0, 0],
    ['2022-11-27T20:00', 'advent', 1, 1],
    ['2022-12-18T20:00', 'advent', 4, 4],
  ];
  for (const [iso, phase, week, candles] of T) {
    const x = await at(D, iso);
    check(`${iso} → ${phase}${week ? ` week ${week}` : ''}, ${candles} candle(s)`, x.phase === phase && x.week === week && x.candles === candles, JSON.stringify({ phase: x.phase, week: x.week, candles: x.candles }));
  }
  let x = await at(D, '2026-11-28T20:00');
  check('outside the window nothing shows (no bulbs, no star, no colliders added)', x.bulbs === 0 && x.star === 0 && !x.starVisible && !x.tree.collider && (await debug(D)).wx.christmas === false);
  const baseColliders = x.colliders;

  // ------------------------------------------------------------------ advent week 1
  step('advent week 1');
  x = await at(D, '2026-11-29T20:00');
  check('advent week 1: soft topper, star faint but visible at night', x.topper > 0.2 && x.topper < 0.5 && x.starVisible && x.star > 0.2 && x.star < 0.5, JSON.stringify(x));
  // The shared list also holds the 성탄 이야기 houses (same window, nat-test checks them): count those apart.
  const natColliders = (await debug(D)).wx.nativity.colliders;
  check('tree and wreath colliders are added (only those two besides the nativity places)', x.tree.collider && x.wreath.collider && x.colliders === baseColliders + 2 + natColliders, `${baseColliders} → ${x.colliders} (nativity ${natColliders})`);
  const wk1Star = x.star;
  const wk1Glow = x.topperGlow;
  await teleport(D, { x: 0, z: 9 });
  await view(D, 0.22, 0.2, 1.6);
  await shot(D, 'plaza-advent1-night');
  await teleport(D, { x: 1.6, z: 5.3 });
  await frames(D, 6);
  x = await xm(D);
  check('near the wreath: "대림절 첫째 주 · 성탄을 기다려요"', x.labelShown && x.label === '대림절 첫째 주 · 성탄을 기다려요', JSON.stringify({ label: x.label, shown: x.labelShown }));
  await D.evaluate(() => window.__WORLDS_TEST__.ownTag(false));
  await look(D, { x: -1.2, z: 6.2 }, { x: 2.6, z: 2.0 }, 0.45, -4);
  await shot(D, 'wreath-week1');
  x = await at(D, '2026-12-06T20:00');
  check('week 2 label: "대림절 둘째 주 · 성탄을 기다려요"', x.label === '대림절 둘째 주 · 성탄을 기다려요', x.label);
  await teleport(D, { x: 0, z: 20 });
  await frames(D, 6);
  check('far from the wreath the label hides', !(await xm(D)).labelShown);
  const wk2Star = (await xm(D)).star;
  const wk4Star = (await at(D, '2026-12-20T20:00')).star;
  check('the star brightens through Advent', wk1Star < wk2Star && wk2Star < wk4Star, `${wk1Star} < ${wk2Star} < ${wk4Star}`);

  // ------------------------------------------------------------------ christmas eve
  step('christmas eve');
  x = await at(D, '2026-12-24T20:00');
  check('Dec 24 20:00: christmas, 5 lit, topper bright with glow, the star at its peak', x.phase === 'christmas' && x.candles === 5 && x.topper === 1 && x.topperGlow > wk1Glow * 2 && x.star > Math.max(0.9, wk4Star), JSON.stringify(x));
  const eveStar = x.star;
  await teleport(D, { x: 1.6, z: 5.3 });
  await frames(D, 6);
  x = await xm(D);
  check('christmas eve wreath label', x.label === '성탄 전야 · 빛으로 오신 예수님' && x.labelShown, x.label);
  await look(D, { x: -1.2, z: 6.2 }, { x: 2.6, z: 2.0 }, 0.45, -4);
  await shot(D, 'wreath-eve');
  await teleport(D, { x: 0, z: 9 });
  await view(D, 0.22, 0.2, 1.6);
  await shot(D, 'plaza-eve-night');
  await look(D, { x: -0.5, z: -9.5 }, { x: 4.93, z: -7.04 }, 0.1, 1);
  await shot(D, 'tree-eve');
  // Star of Bethlehem: low in the south-east sky (east = +x, south = +z).
  await look(D, { x: -4, z: -6 }, { x: -4 + 0.82, z: -6 + 0.57 }, 0.08, 6);
  await shot(D, 'star-night');
  x = await at(D, '2026-12-30T20:00');
  check('afterglow: decorations stay, the eve peaks calm down', x.phase === 'afterglow' && x.candles === 5 && x.topper < 1 && x.star < eveStar && x.star > 0, JSON.stringify({ topper: x.topper, star: x.star }));

  // ------------------------------------------------------------------ star: day, cloud, fog
  step('star vs day and weather');
  await at(D, '2026-12-24T20:00');
  await hours(D, 13);
  x = await xm(D);
  check('by day the star is hidden (and the bulbs are dim)', x.star === 0 && !x.starVisible && x.lightLevel < 0.8, JSON.stringify({ star: x.star, level: x.lightLevel }));
  await hours(D, 20);
  const clearStar = (await xm(D)).star;
  await setWeather({ kind: 'cloudy', tempC: -2 });
  await kindIs(D, 'cloudy');
  await settle(D);
  const cloudStar = (await xm(D)).star;
  await setWeather({ kind: 'fog', tempC: -2 });
  await kindIs(D, 'fog');
  await settle(D);
  const fogStar = (await xm(D)).star;
  check('cloud dims the star, fog hides it', cloudStar < clearStar * 0.35 && fogStar < 0.02, `clear ${clearStar} cloudy ${cloudStar} fog ${fogStar}`);
  await setWeather({ kind: 'clear', tempC: -2, wind: 1 });
  await kindIs(D, 'clear');
  await settle(D);

  // ------------------------------------------------------------------ quality
  step('quality');
  const byQ = {};
  for (const q of ['saver', 'normal', 'sharp']) {
    await quality(D, q);
    await until(D, (v) => window.__WORLDS_DEBUG__.wx.quality === v, q);
    await frames(D, 4);
    const v = await xm(D);
    byQ[q] = { path: v.pathBulbs, tree: v.treeBulbs, all: v.bulbs };
  }
  check('bulbs scale with ⚙ 화면 quality (절약 < 보통 < 선명)', byQ.saver.path < byQ.normal.path && byQ.normal.path < byQ.sharp.path && byQ.saver.tree < byQ.sharp.tree && byQ.saver.path > 40, JSON.stringify(byQ));
  const calls = (await debug(D)).renderer.calls;

  // ------------------------------------------------------------------ dusk path lights
  step('dusk');
  await hours(D, 17.55);
  await teleport(D, { x: 0.6, z: -9 });
  await view(D, 0.12, 0.16, 1.3);
  x = await xm(D);
  check('at dusk the string lights are coming on', x.lightLevel > 0.6, `${x.lightLevel}`);
  await shot(D, 'paths-dusk-lantern-hill');
  await hours(D, 20);

  // ------------------------------------------------------------------ walking
  step('walk the paths');
  await at(D, '2026-12-20T20:00');
  const targets = await D.evaluate(() => {
    const L = { prayerGarden: { x: -52, z: -16, stop: 6 }, campfire: { x: 50, z: -12, stop: 6.5 }, lanternHill: { x: 6, z: -76, stop: 3 }, closet: { x: -40, z: 52, stop: 4.2 }, library: { x: -27, z: -45, stop: 6 } };
    return L;
  });
  for (const [name, t] of Object.entries(targets)) {
    const len = Math.hypot(t.x, t.z);
    const start = { x: (t.x / len) * 12.5, z: (t.z / len) * 12.5 };
    await teleport(D, start);
    const r = await D.evaluate(([a, b, s]) => window.__WORLDS_TEST__.simWalk(a, b, s), [t.x, t.z, t.stop]);
    check(`walk plaza → ${name} along the path: reached, never shoved aside`, r.reached && r.stray < 0.25, JSON.stringify(r));
  }
  await teleport(D, { x: 0, z: 8 });
  let r = await D.evaluate(() => window.__WORLDS_TEST__.simWalk(0, 2.85, 0.15));
  check('spawn → basin: straight walk, the wreath is not in the way', r.reached && r.stray < 0.05, JSON.stringify(r));
  x = await xm(D);
  await teleport(D, { x: x.tree.x - 4, z: x.tree.z + 1 });
  r = await D.evaluate(([a, b]) => window.__WORLDS_TEST__.simWalk(a, b, 0.1, 400), [x.tree.x, x.tree.z]);
  const treeGap = Math.hypot(r.x - x.tree.x, r.z - x.tree.z);
  check('the tree has a collider (walking into it stops at its edge)', !r.reached && treeGap >= x.tree.r, `${treeGap.toFixed(2)} ≥ ${x.tree.r}`);
  const clearOfBasin = Math.hypot(x.tree.x, x.tree.z) - x.tree.r > 2.4 + 2 && Math.hypot(x.wreath.x, x.wreath.z) - x.wreath.r > 2.4 + 0.2;
  check('tree and wreath stay clear of the basin (letter landing)', clearOfBasin, JSON.stringify({ tree: x.tree, wreath: x.wreath }));

  // ------------------------------------------------------------------ letter
  step('letter');
  await teleport(D, { x: 0, z: 6 });
  const letterOk = await until(D, () => ['waiting', 'opened', 'flying'].includes(window.__WORLDS_DEBUG__.m3.letter), null, 30000).then(() => true, () => false);
  check("today's letter still arrives with the decorations up", letterOk, `${(await debug(D)).m3.letter}`);

  // ------------------------------------------------------------------ phone
  step('phone');
  const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const P = await pctx.newPage();
  watch(P, 'phone');
  await join(P, BASE, '폰성탄', '?test=1&shadows=0&time=20:30&noguide=1');
  await kindIs(P, 'clear');
  await at(P, '2026-12-24T20:30');
  await settle(P);
  await look(P, { x: -2.5, z: 10 }, { x: 2.6, z: -4 }, 0.2, 1.4);
  await shot(P, 'phone-portrait');
  const hud = await P.evaluate(() => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    };
    const btns = [...document.querySelectorAll('#hud-bar button, .hud-bar button, #hud button')].filter((b) => b.offsetParent);
    return {
      vw: innerWidth,
      docW: document.documentElement.scrollWidth,
      place: document.querySelector('.place-card') ? box(document.querySelector('.place-card')) : null,
      clock: document.querySelector('.clock-card') ? box(document.querySelector('.clock-card')) : null,
      tools: document.querySelector('#tools') ? box(document.querySelector('#tools')) : null,
      buttons: btns.map((b) => b.textContent.trim()),
    };
  });
  check('phone portrait: HUD clear (no overlap, no sideways scroll)', !overlaps(hud.clock, hud.place) && !overlaps(hud.clock, hud.tools) && hud.docW <= hud.vw, JSON.stringify(hud));
  const a0 = (await xm(P)).anim;
  await P.tap('#btn-settings');
  await P.waitForSelector('.settings-menu');
  const covered = await until(P, () => window.__WORLDS_DEBUG__.wx.covered === true, null, 8000).then(() => true, () => false);
  const c1 = (await xm(P)).anim;
  await sleep(1500);
  const c2 = (await xm(P)).anim;
  check('under a covering sheet the lights stop animating (render on demand)', covered && c1 === c2 && c1 >= a0, `${a0} → ${c1} → ${c2}`);
  await P.keyboard.press('Escape').catch(() => {});

  step('console');
  check('no console errors', errors.length === 0, errors.slice(0, 5).join(' | '));
  console.log(`draw calls (desktop, sharp, plaza): ${calls}; bulbs by quality ${JSON.stringify(byQ)}`);
} catch (err) {
  check(`unexpected error: ${err.message}`, false);
  console.error(err);
} finally {
  await browser?.close().catch(() => {});
  await stopAll();
  dropDb(DB);
  summary();
}
