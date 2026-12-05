// Two real guests use the station, share a sled, and pick separate equipment for their next descent.
import { SLOPE, SLOPE_COURSES, SLOPE_SECONDS, courseCenter, courseLocal, ridePose } from '../../server/dist/shared/slope.js';
import { checkSlopeMotion } from './lib/slope-motion.mjs';
import { check, currentStep, debug, desktop, dropDb, freshDb, join, launch, mobile, startServer, step, stopAll, summary, until, waitHttp } from './lib/harness.mjs';

const port = Number(process.env.TEST_SERVER_PORT ?? 5185);
const base = 'http://127.0.0.1:' + port + '/';
const query = '?at=slope&test=1&noguide=1&shadows=0&time=14:00';
const db = freshDb('slope-' + port);
const sheet = page => page.locator('[data-slope]');
const action = (page, text) => page.locator('#action-btn').filter({ hasText: text });
const ride = page => page.evaluate(() => window.__WORLDS_TEST__.slope());

async function drive(page, viewers, turn, speedKey) {
  const { origin, right, screenX } = await page.evaluate(courses => {
    const world = window.__WORLDS_TEST__;
    const { x, z } = world.playerPos();
    const seatY = window.__WORLDS_DEBUG__.player.y;
    const right = courses[world.slope().course ?? 'winter'].right;
    const screenX = world.libraryScreen(x + right.x, seatY, z + right.z).x - world.libraryScreen(x, seatY, z).x;
    return { origin: { x, z }, right, screenX };
  }, SLOPE_COURSES);
  const direction = Math.sign(screenX) * (turn === 'ArrowRight' ? 1 : -1);
  const pace = speedKey === 'ArrowUp' ? 1 : -1;
  const waitForControls = (p, direction, pace) => until(p, ([direction, pace]) => {
    const ride = window.__WORLDS_TEST__.slope();
    return ride?.direction === direction && ride.pace === pace;
  }, [direction, pace], 6000);
  await page.keyboard.down(turn);
  await page.keyboard.down(speedKey);
  try {
    const movement = until(page, ({ origin, right, direction }) => {
      const world = window.__WORLDS_TEST__;
      if (!world.slope()?.startedAt) return false;
      const p = world.playerPos();
      const shift = (p.x - origin.x) * right.x + (p.z - origin.z) * right.z;
      return direction * shift > .15 && { shift };
    }, { origin, right, direction }, 6000);
    const [sample] = await Promise.all([movement, ...viewers.map(p => waitForControls(p, direction, pace))]);
    const end = await sample.jsonValue();
    const lateralMovement = end.shift;
    check(turn + ' moves across the piste in the pressed screen direction while ' + speedKey + ' changes pace',
      direction * lateralMovement > .1, lateralMovement.toFixed(2) + ' m');
  } catch (error) {
    const sample = await page.evaluate(() => ({ position: window.__WORLDS_TEST__.playerPos(), ride: window.__WORLDS_TEST__.slope() }));
    throw new Error(turn + ' from ' + JSON.stringify(origin) + ' expected direction ' + direction + ', got ' + JSON.stringify(sample), { cause: error });
  } finally {
    await page.keyboard.up(turn);
    await page.keyboard.up(speedKey);
  }
  await Promise.all(viewers.map(p => waitForControls(p, 0, 0)));
  check('releasing ' + turn + ' and ' + speedKey + ' restores neutral controls for all riders', true);
}

async function returnedToStation(page) {
  await page.locator('#toast').filter({ hasText: /코스.*출발대/ }).waitFor({ timeout: 60000 });
  await until(page, start => {
    const test = window.__WORLDS_TEST__;
    const p = test.playerPos();
    return !test.slope() && Math.hypot(p.x - start.x, p.z - start.z) <= start.reach;
  }, { ...SLOPE.start, reach: SLOPE.reach });
  await action(page, /겨울 슬로프/).waitFor();
}

// Follow the flags with the same keyboard used by the driver. Look ahead a few
// metres, turning toward the next stretch and letting go when aligned.
async function steerToRunout(page, course = SLOPE_COURSES.winter, solo = false) {
  await until(page, () => window.__WORLDS_TEST__.slope()?.startedAt);
  await page.keyboard.down('ArrowDown');
  let held, accelerating = false, sawAcceleration = false, screenshot;
  const shotPath = (course.id === 'winter' && process.env.SLOPE_SHOT) ||
    (!solo && process.env.SLOPE_DEST_SHOT_DIR && process.env.SLOPE_DEST_SHOT_DIR + '/qt-slope-' + course.id + '-descent.png');
  const turns = new Set();
  const passedSides = [];
  const deadline = Date.now() + SLOPE_SECONDS.skis * 2000 * course.length / SLOPE_COURSES.winter.length + 10000;
  try {
    while (Date.now() < deadline) {
      const state = await ride(page);
      if (!state) break;
      const { x, z, yaw } = ridePose(state, Date.now());
      const { along, across } = courseLocal(course, x, z);
      const centre = courseCenter(course, along);
      if (Math.abs(centre) > course.width && Math.sign(across) === Math.sign(centre) && passedSides.at(-1) !== Math.sign(across)) {
        passedSides.push(Math.sign(across));
      }
      if (state.pace === 1) sawAcceleration = true;
      if (!accelerating && along >= course.length - 20) {
        await page.keyboard.up('ArrowDown');
        await page.keyboard.down('ArrowUp');
        accelerating = true;
      }
      const lookAhead = 12;
      const difference = (courseCenter(course, along + lookAhead) - across) / lookAhead - Math.tan(yaw - course.yaw);
      const key = difference > .10 ? 'ArrowLeft' : difference < -.10 ? 'ArrowRight' : undefined;
      if (key !== held) {
        if (held) await page.keyboard.up(held);
        if (key) {
          await page.keyboard.down(key);
          turns.add(key);
        }
        held = key;
      }
      if (shotPath && !screenshot && along > .25 * course.length && !held) {
        screenshot = page.screenshot({ path: shotPath, scale: 'css',
          style: '#app > :not(#world-canvas) { visibility: hidden !important }' });
      }
      await page.waitForTimeout(150);
    }
  } finally {
    if (held) await page.keyboard.up(held);
    await page.keyboard.up(accelerating ? 'ArrowUp' : 'ArrowDown');
    await screenshot;
  }
  const end = await finish(page, course);
  const expectedCorners = { winter: 2, bethlehem: 1, library: 3 }[course.id];
  check('the skier follows every bend of ' + course.name + ' and reaches its runout', turns.size === 2 &&
    passedSides.length === expectedCorners && Math.hypot(end.x - course.end.x, end.z - course.end.z) <= course.width,
    passedSides.length + ' of ' + expectedCorners + ' marked bends');
  check('the driver can accelerate into the runout using ArrowUp', sawAcceleration);
}

async function enterStation(page, touch) {
  await action(page, /겨울 슬로프/).waitFor();
  if (touch) await action(page, /겨울 슬로프/).tap();
  else await page.keyboard.press('e');
  await sheet(page).waitFor();
}

async function finish(page, course) {
  await action(page, /다시 타기/).waitFor({ timeout: 30000 });
  const sample = await until(page, course => {
    const world = window.__WORLDS_TEST__, p = world.playerPos();
    return !world.slope() && Math.hypot(p.x - course.end.x, p.z - course.end.z) <= course.width && p;
  }, course);
  return sample.jsonValue();
}

async function rideDestination(page, course, solo = false) {
  await sheet(page).locator('[data-course="' + course.id + '"]').click();
  await sheet(page).getByRole('button', { name: '스키', exact: true }).click();
  await sheet(page).getByRole('button', { name: '출발하기', exact: true }).waitFor();
  const waiting = await ride(page);
  check('the ' + (solo ? 'solo' : 'online') + ' skier boards ' + course.name,
    waiting?.course === course.id && (solo ? waiting.driver === 'local' : waiting.driver !== 'local'));
  await sheet(page).getByRole('button', { name: '출발하기', exact: true }).click();
  await steerToRunout(page, course, solo);
  if (!solo && process.env.SLOPE_DEST_SHOT_DIR) {
    await page.screenshot({ path: process.env.SLOPE_DEST_SHOT_DIR + '/qt-slope-' + course.id + '-arrival.png', scale: 'css' });
  }
}

async function walkPath(page, points) {
  for (const [x, z] of points) {
    const result = await page.evaluate(([x, z]) => window.__WORLDS_TEST__.simWalk(x, z, .6), [x, z]);
    if (!result.reached) throw new Error('walking to ' + [x, z] + ': ' + JSON.stringify(result));
  }
}

async function visitDestination(page, id) {
  const course = SLOPE_COURSES[id];
  if (id === 'bethlehem') await page.evaluate(() => {
    window.__WORLDS_TEST__.weatherDate('2026-12-24T21:00');
    window.__WORLDS_TEST__.timeOfDay(21);
    window.__WORLDS_TEST__.weatherSnap();
  });
  else await page.evaluate(() => window.__WORLDS_TEST__.timeOfDay(14));
  await rideDestination(page, course);
  let path;
  if (id === 'bethlehem') {
    const B = await page.evaluate(() => window.__WORLDS_TEST__.natLayout().sites.find(s => s.id === 'bethlehem'));
    path = [[82, 51], [86, 50], [87, 44], [B.x + 1, B.z + 2.5], [B.x + 4.2, B.z + 2.5]];
    await walkPath(page, path);
    await action(page, /성탄 이야기 말씀 보기/).click();
    await page.locator('.nativity-card').waitFor();
    check('walk from the Bethlehem runout to the manger and read its scripture card',
      (await page.locator('.nativity-card').innerText()).includes('누가복음'));
    await page.keyboard.press('Escape');
  } else {
    const door = await page.evaluate(() => window.__WORLDS_TEST__.libraryDoor());
    path = [[-38, -41], [-33, -36], [door.x, door.z]];
    await walkPath(page, path);
    await action(page, /도서관에 들어가기/).click();
    await until(page, () => window.__WORLDS_TEST__.playerPos().inLibrary);
    check('walk from the library runout and enter the shared library through its door', true);
    await page.locator('#library-exit').click();
    await until(page, () => !window.__WORLDS_TEST__.playerPos().inLibrary);
  }
  await walkPath(page, [...path].reverse().concat([[course.end.x, course.end.z]]));
  await action(page, /다시 타기/).click();
  await enterStation(page, false);
  check('return from ' + course.name + ' to the common equipment station', await sheet(page).isVisible());
}

async function checkLocalSteering(page) {
  await sheet(page).getByRole('button', { name: '썰매', exact: true }).click();
  await sheet(page).getByRole('button', { name: '출발하기', exact: true }).click();
  await until(page, () => window.__WORLDS_TEST__.slope()?.startedAt);
  // Four key edges inside one browser task: there is no render frame between them.
  const { taps, typing } = await page.evaluate(() => {
    const commands = [];
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data === 'string' && data.includes('"steer"')) commands.push(JSON.parse(data));
      return send.call(this, data);
    };
    let typing;
    try {
      for (const code of ['ArrowLeft', 'ArrowRight']) {
        for (const type of ['keydown', 'keyup']) window.dispatchEvent(new KeyboardEvent(type, { code, key: code, bubbles: true }));
      }
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowLeft', bubbles: true }));
      const input = document.body.appendChild(document.createElement('input'));
      input.focus();
      const keyUp = new KeyboardEvent('keyup', { code: 'ArrowLeft', bubbles: true, cancelable: true });
      input.dispatchEvent(keyUp);
      typing = !keyUp.defaultPrevented;
      input.remove();
    } finally {
      WebSocket.prototype.send = send;
    }
    return { taps: commands, typing };
  });
  check('two taps between frames reach the server in order', taps.slice(0, 4).map(m => m.direction).join(',') === '1,0,-1,0');
  check('releasing a held turn in a text field clears it and preserves text input',
    typing && taps.slice(4).map(m => m.direction).join(',') === '1,0');
  const released = taps.at(-1)?.inputSeq ?? 0;
  await until(page, seq => window.__WORLDS_TEST__.slope()?.inputSeq === seq, released);
  // Hold only steering messages. Both clocks, the server and the renderer keep running.
  const flush = await page.evaluateHandle(() => {
    const send = WebSocket.prototype.send;
    const pending = [];
    WebSocket.prototype.send = function (data) {
      const message = typeof data === 'string' && data.includes('"steer"') && JSON.parse(data);
      if (message?.t === 'slope' && message.op === 'steer') pending.push([this, data]);
      else send.call(this, data);
    };
    return () => {
      WebSocket.prototype.send = send;
      for (const [socket, data] of pending) send.call(socket, data);
    };
  });
  try {
    const startX = await page.evaluate(() => window.__WORLDS_TEST__.playerPos().x);
    await page.keyboard.down('ArrowLeft');
    await until(page, startX => {
      const test = window.__WORLDS_TEST__;
      return test.slope()?.direction === 0 && test.playerPos().x > startX + .15;
    }, startX, 5000);
    check('the driver sees the sled turn before the server receives the key', true);
  } finally {
    await page.keyboard.up('ArrowLeft');
    await flush.evaluate(release => release());
    await flush.dispose();
  }
  await until(page, seq => {
    const state = window.__WORLDS_TEST__.slope();
    return state?.inputSeq >= seq + 2 && state.direction === 0;
  }, released, 5000);
  check('the server acknowledges the latest release after a delayed turn', true);
}

let browser;
try {
  startServer(port, db, { SERVE_CLIENT: '1' });
  await waitHttp(base + 'health');
  browser = await launch();
  await checkSlopeMotion(browser);
  const desktopContext = await browser.newContext({ ...desktop, viewport: { width: 800, height: 450 }, deviceScaleFactor: .75 });
  const phoneContext = await browser.newContext({ ...mobile, deviceScaleFactor: 1 });
  const a = await desktopContext.newPage(), b = await phoneContext.newPage();
  const pages = [a, b];
  const errors = [];
  for (const page of pages) {
    page.setDefaultTimeout(30000);
    page.on('pageerror', e => errors.push(e.message));
  }

  step('shared sled boarding');
  await Promise.all([join(a, base, '눈사람', query), join(b, base, '눈꽃', query)]);
  await Promise.all([enterStation(a, false), enterStation(b, true)]);
  for (const label of ['썰매', '스키', '스노보드']) {
    check('the hill station offers ' + label, await sheet(a).getByRole('button', { name: label, exact: true }).isVisible());
  }
  for (const course of Object.values(SLOPE_COURSES)) {
    const choice = sheet(a).locator('[data-course="' + course.id + '"]');
    await choice.click();
    const detail = await sheet(a).locator('[aria-live="polite"]').innerText();
    check('the station describes the selected ' + course.name + ' route before boarding',
      await choice.getAttribute('aria-pressed') === 'true' && detail.includes(course.length + 'm') && detail.includes(course.description));
  }
  await sheet(a).locator('[data-course="bethlehem"]').click();
  await sheet(b).locator('[data-course="library"]').tap();
  await sheet(a).getByRole('button', { name: '썰매', exact: true }).click();
  await sheet(b).getByRole('button', { name: /뒷자리 타기/ }).tap();
  await Promise.all(pages.map(p => until(p, () => !!window.__WORLDS_TEST__.slope()?.passenger)));
  const [driver, passenger] = await Promise.all(pages.map(debug));
  const waiting = await ride(a);
  check('a guest occupies the rear seat of the same stationary sled', waiting.gear === 'sled' && waiting.course === 'bethlehem' && (await ride(b)).course === waiting.course &&
    waiting.driver === driver.net.id && waiting.passenger === passenger.net.id && !waiting.startedAt &&
    (await ride(b)).driver === waiting.driver);

  await Promise.all(pages.map((p, i) => until(p, passenger => {
    const { player, net } = window.__WORLDS_DEBUG__;
    const other = net.remotes.find(r => r.visible);
    if (!other) return false;
    const distance = Math.hypot(other.x - player.x, other.z - player.z);
    return distance > .60 && distance < 1.5 && (passenger ? other.z > player.z : other.z < player.z);
  }, i === 1)));
  check('both clients see the passenger in the second seat, behind the driver', true);

  step('shared downhill');
  // Arm both observers before the lift. The shared run checks passengers and
  // brakes; the dedicated uphill-camera run below checks lateral steering.
  const seating = Promise.all(pages.map(async (p, index) => {
    const pose = await p.waitForFunction(course => {
      const state = window.__WORLDS_TEST__.slope();
      if (!state?.startedAt || state.pace !== -1) return false;
      const live = window.__WORLDS_TEST__.playerPos();
      const { player, net } = window.__WORLDS_DEBUG__;
      const other = net.remotes.find(r => r.visible);
      const { forward, start } = course;
      const along = (live.x - start.x) * forward.x + (live.z - start.z) * forward.z;
      if (!other || along < 2 || along > course.length - 5) return false;
      const otherAhead = (other.x - player.x) * forward.x + (other.z - player.z) * forward.z > 0;
      const distance = Math.hypot(other.x - player.x, other.z - player.z);
      // Both positions for measuring seat spacing must come from the same frame.
      const sampledAlong = (player.x - start.x) * forward.x + (player.z - start.z) * forward.z;
      if (sampledAlong < 2 || sampledAlong > course.length - 5 || other.pose !== 'sit' || Math.abs(distance - 1.04) >= .06) return false;
      return { startedAt: state.startedAt, distance, otherAhead };
    }, SLOPE_COURSES.bethlehem, { polling: 'raf' });
    const { startedAt, distance, otherAhead } = await pose.jsonValue();
    return { startedAt, distance, behind: otherAhead === (index === 1) };
  }));
  await a.keyboard.down('ArrowDown');
  let midRun;
  try {
    await sheet(a).getByRole('button', { name: '출발하기', exact: true }).click();
    [midRun] = await Promise.all([seating, ...pages.map(returnedToStation)]);
    const position = () => a.evaluate(() => window.__WORLDS_TEST__.playerPos());
    const before = await position();
    // A repeat of the held brake after returning must not move the walker.
    await a.keyboard.down('ArrowDown');
    await a.waitForTimeout(750);
    const after = await position();
    check('a held brake does not walk the rider away after an off-course return',
      Math.hypot(after.x - before.x, after.z - before.z) < .05);
  } finally {
    await a.keyboard.up('ArrowDown');
  }
  check('driver and passenger descend together with one shared start time', midRun[0].startedAt === midRun[1].startedAt);
  check('both views receive the held brake while moving along the selected course', true);
  // At speed the ordinary remote-avatar interpolation delay would place the other rider off the sled.
  check('both views keep the rear rider seated on the sled at speed',
    midRun.every(p => Math.abs(p.distance - 1.04) < .06 && p.behind),
    midRun.map(p => p.distance.toFixed(2) + ' m').join(', '));
  check('both riders get the off-course notice and return to the station', true);
  await Promise.all([enterStation(a, false), enterStation(b, true)]);

  step('independent skis and snowboard');
  await sheet(a).locator('[data-course="winter"]').click();
  await sheet(b).locator('[data-course="library"]').tap();
  await Promise.all([
    sheet(a).getByRole('button', { name: '스키', exact: true }).click(),
    sheet(b).getByRole('button', { name: '스노보드', exact: true }).tap(),
  ]);
  await Promise.all(pages.map(p => sheet(p).getByRole('button', { name: '출발하기', exact: true }).waitFor()));
  check('both guests can re-equip independently after leaving the piste', (await ride(a)).gear === 'skis' && (await ride(a)).course === 'winter' &&
    (await ride(b)).gear === 'board' && (await ride(b)).course === 'library');
  await sheet(b).getByRole('button', { name: '출발하기', exact: true }).tap();
  await sheet(a).getByRole('button', { name: '출발하기', exact: true }).click();
  await until(a, () => window.__WORLDS_TEST__.slope()?.startedAt);
  await a.keyboard.press('e');
  await until(a, () => !window.__WORLDS_TEST__.slope());
  check('dismounting skis does not end the other guest’s snowboard descent',
    (await ride(b))?.gear === 'board');
  await returnedToStation(b);
  check('a snowboarder who never steers misses the bend and returns to the station', true);

  step('disconnect cleanup');
  await enterStation(b, true);
  await sheet(b).getByRole('button', { name: '썰매', exact: true }).tap();
  await until(b, () => window.__WORLDS_TEST__.slope()?.gear === 'sled');
  const nearStart = await ride(b);
  await a.evaluate(p => window.__WORLDS_TEST__.teleport(p.x, p.z), SLOPE.start);
  await enterStation(a, false);
  const rearSeat = sheet(a).getByRole('button', { name: /뒷자리 타기/ });
  await rearSeat.waitFor();
  await phoneContext.close();
  await rearSeat.waitFor({ state: 'hidden' });
  check('a disconnected driver’s waiting sled is removed from the station', nearStart?.driver === passenger.net.id);
  step('steer with the camera facing uphill');
  await sheet(a).locator('[data-course="winter"]').click();
  await sheet(a).getByRole('button', { name: '스키', exact: true }).click();
  await sheet(a).getByRole('button', { name: '출발하기', exact: true }).click();
  await until(a, () => window.__WORLDS_TEST__.slope()?.startedAt);
  await a.evaluate(() => window.__WORLDS_TEST__.view(0, .22));
  await drive(a, [a], 'ArrowRight', 'ArrowDown');
  await a.keyboard.press('e');
  await until(a, () => !window.__WORLDS_TEST__.slope());
  await a.evaluate(p => window.__WORLDS_TEST__.teleport(p.x, p.z), SLOPE.start);
  await enterStation(a, false);
  step('steer both bends to the runout');
  await sheet(a).getByRole('button', { name: '스키', exact: true }).click();
  await sheet(a).getByRole('button', { name: '출발하기', exact: true }).click();
  await steerToRunout(a);
  await action(a, /다시 타기/).click();
  await enterStation(a, false);
  check('a successful finish offers the return trip to the station', await sheet(a).isVisible());
  for (const id of ['bethlehem', 'library']) {
    step(id + ' downhill and walk into the destination');
    await visitDestination(a, id);
  }
  step('local steering prediction');
  await sheet(a).locator('[data-course="winter"]').click();
  await checkLocalSteering(a);
  await desktopContext.close();
  step('offline solo destination');
  const local = await browser.newPage({ viewport: { width: 640, height: 380 }, deviceScaleFactor: .75 });
  local.on('pageerror', e => errors.push(e.message));
  await local.routeWebSocket('**/*', socket => socket.close());
  await local.goto(base + query);
  await local.fill('#nickname', '눈길');
  await local.click('#entry-submit');
  await local.locator('#entry-solo').click();
  await enterStation(local, false);
  await rideDestination(local, SLOPE_COURSES.bethlehem, true);
  await action(local, /다시 타기/).click();
  await enterStation(local, false);
  check('solo mode returns from Bethlehem to the same station', await sheet(local).isVisible());
  check('no uncaught browser errors', !errors.length, errors.join(' | '));
} catch (err) {
  check('slope scenario: ' + currentStep(), false, String(err.stack || err));
} finally {
  await browser?.close();
  await stopAll();
  dropDb(db);
}
process.exit(summary());
