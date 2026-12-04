// Two real guests use the station, share a sled, and pick separate equipment for their next descent.
import { SLOPE, SLOPE_SECONDS, ridePose, slopeCenter } from '../../server/dist/shared/slope.js';
import { check, currentStep, debug, desktop, dropDb, freshDb, join, launch, mobile, startServer, step, stopAll, summary, until, waitHttp } from './lib/harness.mjs';

const port = Number(process.env.TEST_SERVER_PORT ?? 5185);
const base = 'http://127.0.0.1:' + port + '/';
const query = '?at=slope&test=1&noguide=1&shadows=0&time=14:00';
const db = freshDb('slope-' + port);
const sheet = page => page.locator('[data-slope]');
const action = (page, text) => page.locator('#action-btn').filter({ hasText: text });
const ride = page => page.evaluate(() => window.__WORLDS_TEST__.slope());

async function drive(page, viewers, turn, speedKey) {
  const { x, screenX } = await page.evaluate(() => {
    const world = window.__WORLDS_TEST__;
    const { x, z } = world.playerPos();
    const screenX = world.libraryScreen(x + 1, 5, z).x - world.libraryScreen(x, 5, z).x;
    return { x, screenX };
  });
  const direction = Math.sign(screenX) * (turn === 'ArrowRight' ? 1 : -1);
  const pace = speedKey === 'ArrowUp' ? 1 : -1;
  const waitForControls = (p, direction, pace) => until(p, ([direction, pace]) => {
    const ride = window.__WORLDS_TEST__.slope();
    return ride?.direction === direction && ride.pace === pace;
  }, [direction, pace], 6000);
  await page.keyboard.down(turn);
  await page.keyboard.down(speedKey);
  try {
    const movement = until(page, ({ x, direction }) => {
      const position = window.__WORLDS_TEST__.playerPos();
      return direction * (position.x - x) > .15 && position;
    }, { x, direction }, 6000);
    const [sample] = await Promise.all([movement, ...viewers.map(p => waitForControls(p, direction, pace))]);
    const end = await sample.jsonValue();
    const lateralMovement = end.x - x;
    check(turn + ' moves across the piste in the pressed screen direction while ' + speedKey + ' changes pace',
      direction * lateralMovement > .1, lateralMovement.toFixed(2) + ' m');
  } catch (error) {
    const sample = await page.evaluate(() => ({ position: window.__WORLDS_TEST__.playerPos(), ride: window.__WORLDS_TEST__.slope() }));
    throw new Error(turn + ' from x=' + x + ' expected direction ' + direction + ', got ' + JSON.stringify(sample), { cause: error });
  } finally {
    await page.keyboard.up(turn);
    await page.keyboard.up(speedKey);
  }
  await Promise.all(viewers.map(p => waitForControls(p, 0, 0)));
  check('releasing ' + turn + ' and ' + speedKey + ' restores neutral controls for all riders', true);
}

async function returnedToStation(page) {
  await page.locator('#toast').filter({ hasText: /깃발.*출발대/ }).waitFor({ timeout: 60000 });
  await until(page, start => {
    const test = window.__WORLDS_TEST__;
    const p = test.playerPos();
    return !test.slope() && Math.hypot(p.x - start.x, p.z - start.z) <= start.reach;
  }, { ...SLOPE.start, reach: SLOPE.reach });
  await action(page, /겨울 슬로프/).waitFor();
}

async function holdThroughReturn(driver, viewers) {
  await driver.keyboard.down('ArrowLeft');
  try {
    await Promise.all(viewers.map(returnedToStation));
    const position = () => driver.evaluate(() => window.__WORLDS_TEST__.playerPos());
    const before = await position();
    // Pressing a held key again sends the browser's auto-repeat event.
    await driver.keyboard.down('ArrowLeft');
    await driver.waitForTimeout(750);
    const after = await position();
    check('a held turn key does not walk the rider away after an off-course return',
      Math.hypot(after.x - before.x, after.z - before.z) < .05);
  } finally {
    await driver.keyboard.up('ArrowLeft');
  }
}

// Follow the flags with the same keyboard used by the driver. Look ahead a few
// metres, turning toward the next stretch and letting go when aligned.
async function steerToRunout(page) {
  await until(page, () => window.__WORLDS_TEST__.slope()?.startedAt);
  await page.keyboard.down('ArrowDown');
  let held, accelerating = false, sawAcceleration = false, screenshotTaken = false;
  const turns = new Set();
  const deadline = Date.now() + SLOPE_SECONDS.skis * 2000 + 10000;
  try {
    while (Date.now() < deadline) {
      const state = await ride(page);
      if (!state) break;
      const { x, z, yaw } = ridePose(state, Date.now());
      if (state.pace === 1) sawAcceleration = true;
      if (!accelerating && z >= SLOPE.end.z - 20) {
        await page.keyboard.up('ArrowDown');
        await page.keyboard.down('ArrowUp');
        accelerating = true;
      }
      const lookAhead = 12;
      const difference = (slopeCenter(z + lookAhead) - x) / lookAhead - Math.tan(yaw);
      const key = difference > .10 ? 'ArrowLeft' : difference < -.10 ? 'ArrowRight' : undefined;
      if (key !== held) {
        if (held) await page.keyboard.up(held);
        if (key) {
          await page.keyboard.down(key);
          turns.add(key);
        }
        held = key;
      }
      if (process.env.SLOPE_SHOT && !screenshotTaken && z > SLOPE.start.z + 42 && !held) {
        await page.screenshot({ path: process.env.SLOPE_SHOT });
        screenshotTaken = true;
      }
      await page.waitForTimeout(150);
    }
  } finally {
    if (held) await page.keyboard.up(held);
    await page.keyboard.up(accelerating ? 'ArrowUp' : 'ArrowDown');
  }
  const end = await finish(page);
  check('the skier steers through both bends and reaches the runout', turns.size === 2 &&
    Math.abs(end.z - SLOPE.end.z) < 4 && Math.abs(end.x - SLOPE.end.x) <= SLOPE.width);
  check('the driver can accelerate into the runout using ArrowUp', sawAcceleration);
}

async function enterStation(page, touch) {
  await action(page, /겨울 슬로프/).waitFor();
  if (touch) await action(page, /겨울 슬로프/).tap();
  else await page.keyboard.press('e');
  await sheet(page).waitFor();
}

async function finish(page) {
  await action(page, /다시 타기/).waitFor({ timeout: 30000 });
  const sample = await until(page, finish => {
    const p = window.__WORLDS_DEBUG__.player;
    return !window.__WORLDS_TEST__.slope() && Math.abs(p.z - finish) < 4 && p;
  }, SLOPE.end.z);
  return sample.jsonValue();
}

let browser;
try {
  startServer(port, db, { SERVE_CLIENT: '1' });
  await waitHttp(base + 'health');
  browser = await launch();
  const desktopContext = await browser.newContext({ ...desktop, viewport: { width: 800, height: 450 } });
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
  await sheet(a).getByRole('button', { name: '썰매', exact: true }).click();
  await sheet(b).getByRole('button', { name: /뒷자리 타기/ }).tap();
  await Promise.all(pages.map(p => until(p, () => !!window.__WORLDS_TEST__.slope()?.passenger)));
  const [driver, passenger] = await Promise.all(pages.map(debug));
  const waiting = await ride(a);
  check('a guest occupies the rear seat of the same stationary sled', waiting.gear === 'sled' &&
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
  await sheet(a).getByRole('button', { name: '출발하기', exact: true }).click();
  await sheet(a).waitFor({ state: 'hidden' });
  await drive(a, pages, 'ArrowLeft', 'ArrowDown');
  const midRun = await Promise.all(pages.map(async (p, index) => {
    const pose = await until(p, ({ start, finish }) => {
      const { player, net } = window.__WORLDS_DEBUG__;
      const other = net.remotes.find(r => r.visible);
      if (!other || player.z < start + 2 || player.z > finish - 10 || !window.__WORLDS_TEST__.slope()?.startedAt) return false;
      return { distance: Math.hypot(other.x - player.x, other.z - player.z), otherAhead: other.z > player.z, seated: other.pose === 'sit' };
    }, { start: SLOPE.start.z, finish: SLOPE.end.z });
    const { distance, otherAhead, seated } = await pose.jsonValue();
    return { distance, seated, behind: otherAhead === (index === 1) };
  }));
  // At speed the ordinary remote-avatar interpolation delay would place the other rider off the sled.
  check('both views keep the rear rider seated on the sled at speed',
    midRun.every(p => Math.abs(p.distance - 1.04) < .06 && p.behind && p.seated),
    midRun.map(p => p.distance.toFixed(2) + ' m').join(', '));
  const tandem = await Promise.all(pages.map(ride));
  check('driver and passenger descend together with one shared start time', tandem[0].startedAt === tandem[1].startedAt);
  await holdThroughReturn(a, pages);
  check('both riders get the off-course notice and return to the station', true);
  await Promise.all([enterStation(a, false), enterStation(b, true)]);

  step('independent skis and snowboard');
  await Promise.all([
    sheet(a).getByRole('button', { name: '스키', exact: true }).click(),
    sheet(b).getByRole('button', { name: '스노보드', exact: true }).tap(),
  ]);
  await Promise.all(pages.map(p => sheet(p).getByRole('button', { name: '출발하기', exact: true }).waitFor()));
  check('both guests can re-equip independently after leaving the piste', (await ride(a)).gear === 'skis' && (await ride(b)).gear === 'board');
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
  step('steer both bends to the runout');
  if (process.env.SLOPE_SHOT) await a.setViewportSize(desktop.viewport);
  await sheet(a).getByRole('button', { name: '스키', exact: true }).click();
  await sheet(a).getByRole('button', { name: '출발하기', exact: true }).click();
  await until(a, () => window.__WORLDS_TEST__.slope()?.startedAt);
  await a.evaluate(() => window.__WORLDS_TEST__.view(0, .22));
  await drive(a, [a], 'ArrowRight', 'ArrowDown');
  await a.evaluate(() => window.__WORLDS_TEST__.view(Math.PI, .22));
  await steerToRunout(a);
  await action(a, /다시 타기/).click();
  await enterStation(a, false);
  check('a successful finish offers the return trip to the station', await sheet(a).isVisible());
  check('no uncaught browser errors', !errors.length, errors.join(' | '));
} catch (err) {
  check('slope scenario: ' + currentStep(), false, String(err.stack || err));
} finally {
  await browser?.close();
  await stopAll();
  dropDb(db);
}
process.exit(summary());
