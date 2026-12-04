// Two real guests use the station, share a sled, and pick separate equipment for their next descent.
import { SLOPE, slopeCenter } from '../../server/dist/shared/slope.js';
import { check, currentStep, debug, desktop, dropDb, freshDb, join, launch, mobile, startServer, step, stopAll, summary, until, waitHttp } from './lib/harness.mjs';

const port = Number(process.env.TEST_SERVER_PORT ?? 5185);
const base = 'http://127.0.0.1:' + port + '/';
const query = '?at=slope&test=1&noguide=1&shadows=0&time=14:00';
const db = freshDb('slope-' + port);
const sheet = page => page.locator('[data-slope]');
const action = (page, text) => page.locator('#action-btn').filter({ hasText: text });
const ride = page => page.evaluate(() => window.__WORLDS_TEST__.slope());

async function drive(page, viewers, turn, speedKey) {
  const { x, z, screenX } = await page.evaluate(() => {
    const world = window.__WORLDS_TEST__;
    const { x, z } = world.playerPos();
    const screenX = world.libraryScreen(x + 1, 5, z).x - world.libraryScreen(x, 5, z).x;
    return { x, z, screenX };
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
    await Promise.all(viewers.map(p => waitForControls(p, direction, pace)));
    const appliedZ = await page.evaluate(() => window.__WORLDS_TEST__.playerPos().z);
    const sample = await until(page, startZ => {
      const position = window.__WORLDS_TEST__.playerPos();
      return position.z > startZ + 2.5 && position;
    }, appliedZ, 6000);
    const end = await sample.jsonValue();
    const laneChange = (end.x - slopeCenter(end.z)) - (x - slopeCenter(z));
    check(turn + ' moves across the piste in the pressed screen direction while ' + speedKey + ' changes pace',
      direction * laneChange > .1, laneChange.toFixed(2) + ' m');
  } finally {
    await page.keyboard.up(turn);
    await page.keyboard.up(speedKey);
  }
  await Promise.all(viewers.map(p => waitForControls(p, 0, 0)));
  check('releasing ' + turn + ' and ' + speedKey + ' restores neutral controls for all riders', true);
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
  const desktopContext = await browser.newContext(desktop);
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
  if (process.env.SLOPE_SHOT) {
    await sheet(a).waitFor({ state: 'hidden' });
    await a.evaluate(() => window.__WORLDS_TEST__.view(Math.PI - .98, .22));
  }
  const midRun = await Promise.all(pages.map(async (p, index) => {
    const pose = await until(p, ({ start, finish }) => {
      const { player, net } = window.__WORLDS_DEBUG__;
      const other = net.remotes.find(r => r.visible);
      if (!other || player.z < start + 10 || player.z > finish - 10 || !window.__WORLDS_TEST__.slope()?.startedAt) return false;
      return { distance: Math.hypot(other.x - player.x, other.z - player.z), otherAhead: other.z > player.z, seated: other.pose === 'sit' };
    }, { start: SLOPE.start.z, finish: SLOPE.end.z });
    const { distance, otherAhead, seated } = await pose.jsonValue();
    return { distance, seated, behind: otherAhead === (index === 1) };
  }));
  // At speed the ordinary remote-avatar interpolation delay would place the other rider off the sled.
  check('both views keep the rear rider seated on the sled at speed',
    midRun.every(p => Math.abs(p.distance - 1.04) < .06 && p.behind && p.seated),
    midRun.map(p => p.distance.toFixed(2) + ' m').join(', '));
  if (process.env.SLOPE_SHOT) await a.screenshot({ path: process.env.SLOPE_SHOT });
  const tandem = await Promise.all(pages.map(ride));
  check('driver and passenger descend together with one shared start time', tandem[0].startedAt === tandem[1].startedAt);
  const positions = await Promise.all(pages.map(finish));
  check('both riders arrive downhill at the runout',
    positions.every(p => Math.abs(p.z - SLOPE.end.z) < 5 && p.y < driver.player.y - 4),
    JSON.stringify({ start: driver.player, finish: positions }));
  await Promise.all([action(a, /다시 타기/).click(), action(b, /다시 타기/).tap()]);
  await Promise.all([enterStation(a, false), enterStation(b, true)]);

  step('independent skis and snowboard');
  await Promise.all([
    sheet(a).getByRole('button', { name: '스키', exact: true }).click(),
    sheet(b).getByRole('button', { name: '스노보드', exact: true }).tap(),
  ]);
  await Promise.all(pages.map(p => sheet(p).getByRole('button', { name: '출발하기', exact: true }).waitFor()));
  check('each guest can choose their own equipment', (await ride(a)).gear === 'skis' && (await ride(b)).gear === 'board');
  await Promise.all([
    sheet(a).getByRole('button', { name: '출발하기', exact: true }).click(),
    sheet(b).getByRole('button', { name: '출발하기', exact: true }).tap(),
  ]);
  await Promise.all(pages.map(p => until(p, z => window.__WORLDS_TEST__.slope()?.startedAt &&
    window.__WORLDS_TEST__.playerPos().z > z + 1, SLOPE.start.z)));
  await a.evaluate(() => window.__WORLDS_TEST__.view(0, .22));
  await drive(a, [a], 'ArrowRight', 'ArrowUp');
  await a.keyboard.press('e');
  await until(a, () => !window.__WORLDS_TEST__.slope());
  check('dismounting skis does not end the other guest’s snowboard descent',
    (await ride(b))?.gear === 'board' && Math.abs((await finish(b)).z - SLOPE.end.z) < 5);

  step('disconnect cleanup');
  await action(b, /다시 타기/).tap();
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
  check('no uncaught browser errors', !errors.length, errors.join(' | '));
} catch (err) {
  check('slope scenario: ' + currentStep(), false, String(err.stack || err));
} finally {
  await browser?.close();
  await stopAll();
  dropDb(db);
}
process.exit(summary());
