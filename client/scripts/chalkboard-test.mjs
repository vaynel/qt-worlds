// Daily guestbook: independent browsers draw on the same surface and erase only the touched pixels.
import {
  check, currentStep, desktop, dropDb, freshDb, join, launch, loginJoin, mobile,
  startServer, step, stopAll, summary, teleport, until, waitHttp,
} from './lib/harness.mjs';
import { openDb } from '../../server/dist/server/src/db.js';
import { CHALKBOARD } from '../../server/dist/shared/chalkboard.js';

const port = Number(process.env.TEST_SERVER_PORT ?? 5184);
const base = 'http://127.0.0.1:' + port + '/';
const db = freshDb('chalkboard-' + port);
const query = '?at=chalkboard&test=1&noguide=1&shadows=0&time=14:00';
const surface = '.chalkboard-sheet canvas';
const overview = page => page.getByRole('button', { name: '칠판 전체', exact: true });

async function openBoard(page, touch) {
  const action = page.locator('#action-btn').filter({ hasText: /칠판/ });
  await action.waitFor();
  if (touch) await action.tap();
  else await page.keyboard.press('e');
  await page.locator(surface).waitFor();
  await page.locator('.chalkboard-sheet .chalkboard-note').first().filter({ hasText: /[0-9]/ }).waitFor();
}

async function stroke(page, from, to, touch = false) {
  const canvas = page.locator(surface);
  await canvas.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await canvas.evaluate(node => {
    const box = node.getBoundingClientRect();
    return { x: box.left + node.clientLeft, y: box.top + node.clientTop, width: node.clientWidth, height: node.clientHeight };
  });
  const point = ([u, v]) => ({ x: x + width * u, y: y + height * v });
  const a = point(from), b = point(to);
  if (touch) {
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [a] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [b] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally { await cdp.detach(); }
  } else {
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await page.mouse.up();
  }
}

// Inspect the visible drawing, independently of the server bitmap and local optimistic state.
// A small cell neighbourhood tolerates subpixel rounding between touch and desktop viewports.
async function seeInk(page, points, inWorld = false) {
  await until(page, ({ selector, points, inWorld, width, height }) => {
    let canvas = document.querySelector(selector);
    if (inWorld) {
      const board = window.chalkScenes.map(scene => scene.getObjectByName('오늘의 칠판 방명록')).find(Boolean);
      canvas = board?.children.map(mesh => mesh.material.map?.image).find(image => image?.width === width && image.height === height);
    }
    if (!canvas) return false;
    const ctx = canvas.getContext('2d');
    return points.every(([u, v, ink]) => {
      const x = Math.round(u * canvas.width), y = Math.round(v * canvas.height);
      const radius = inWorld || canvas.classList.contains('chalkboard-overview') ? 2 : 5;
      const pixels = ctx.getImageData(x - radius, y - radius, 2 * radius + 1, 2 * radius + 1).data;
      let chalk = false;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] > 175 && pixels[i + 1] > 175 && pixels[i + 2] > 140 && pixels[i + 3] > 120) chalk = true;
      }
      return ink === chalk;
    });
  }, { selector: surface, points, inWorld, width: CHALKBOARD.width, height: CHALKBOARD.height });
}

let browser;
try {
  startServer(port, db, { SERVE_CLIENT: '1', WORLDS_AUTH_MOCK: '1' });
  await waitHttp(base + 'health');
  browser = await launch();
  const desk = await browser.newContext(desktop);
  const phone = await browser.newContext({ ...mobile, deviceScaleFactor: 1 });
  for (const context of [desk, phone])
    await context.addInitScript(() => localStorage.setItem('worlds.graphics.quality', 'saver'));
  // Observe the actual slate texture while the member is looking at a magnified section.
  await desk.addInitScript(() => {
    window.chalkScenes = [];
    window.__THREE_DEVTOOLS__ = new EventTarget();
    window.__THREE_DEVTOOLS__.addEventListener('observe', ({ detail }) => {
      if (detail.isScene) window.chalkScenes.push(detail);
    });
  });
  const a = await desk.newPage(), b = await phone.newPage();
  const errors = [];
  for (const page of [a, b]) page.on('pageerror', e => errors.push(e.message));
  step('plaza board');
  await Promise.all([loginJoin(a, base, 'chalk-a', '분필하나', query), join(b, base, '칠판손님', query)]);
  if (process.env.CHALKBOARD_WORLD_SHOT) {
    await a.locator('#loading').waitFor({ state: 'detached' });
    await a.screenshot({ path: process.env.CHALKBOARD_WORLD_SHOT });
  }
  await teleport(a, { x: CHALKBOARD.x + 2, z: CHALKBOARD.z + CHALKBOARD.faceWidth / 2 });
  await Promise.all([openBoard(a, false), openBoard(b, true)]);
  check('the slate opens from its far end', await a.locator(surface).isVisible());
  const bounds = page => page.locator(surface).evaluate(node => {
    const sheet = node.closest('.sheet');
    const face = node.getBoundingClientRect();
    const tools = sheet.querySelector('.chalkboard-tools').getBoundingClientRect();
    return { width: node.clientWidth, height: node.clientHeight, fits: sheet.scrollWidth <= sheet.clientWidth &&
      face.left >= 0 && face.right <= innerWidth && face.top >= 0 && face.bottom <= innerHeight && tools.bottom <= innerHeight };
  });
  const [large, small] = await Promise.all([bounds(a), bounds(b)]);
  check('larger desktop and portrait drawing areas fit together with their tools',
    large.width > 720 && small.height >= 250 && large.fits && small.fits, JSON.stringify({ large, small }));
  const surfaceState = async () => (await a.request.get(base + 'api/chalkboard')).json();
  const blank = await surfaceState();
  check('public board carries just the date, version and anonymous drawing',
    Object.keys(blank).sort().join(',') === 'day,pixels,version');
  const erase = { day: blank.day, requestId: 'chalk-test-guest-erase', tool: 'eraser', points: [[150, 90]] };
  const guestWrite = await b.request.post(base + 'api/chalkboard', { data: erase });
  check('a guest can open the board but cannot change it', guestWrite.status() === 401);

  step('choose a writing area');
  const center = [.5, .5];
  await Promise.all([stroke(a, center, center), stroke(b, center, center, true)]);
  await Promise.all([overview(a).waitFor(), overview(b).waitFor()]);
  await stroke(b, [.2, .8], [.8, .8], true);
  check('members pick a spot without writing; guests can magnify it and cannot draw',
    (await surfaceState()).version === blank.version);
  await overview(b).tap();

  step('mouse drawing');
  await stroke(a, [.2, .5], [.8, .5]);
  const centerLine = [[.43, .5, true], [.5, .5, true], [.57, .5, true], [.3, .5, false], [.7, .5, false]];
  await Promise.all([seeInk(b, centerLine), seeInk(a, centerLine, true)]);
  check('a guest and the actual 3D slate show the full board while the author writes magnified', true);
  const bits = Buffer.from((await surfaceState()).pixels, 'base64');
  const inkRows = [];
  for (let y = 0; y < CHALKBOARD.height; y++) {
    let ink = 0;
    for (let x = 0; x < CHALKBOARD.width; x++) {
      const i = y * CHALKBOARD.width + x;
      if (bits[i >> 3] & (1 << (i & 7))) ink++;
    }
    if (ink) inkRows.push(ink);
  }
  const expectedLength = CHALKBOARD.width * .60 / 3;
  check('a gesture across 60% of the editor leaves a one-pixel-wide stroke across 20% of the board',
    inkRows.length === 1 && Math.abs(inkRows[0] - expectedLength) <= 2, JSON.stringify(inkRows));
  await stroke(b, center, center, true);
  await seeInk(b, [[.3, .5, true], [.7, .5, true]]);
  await b.setViewportSize({ width: 844, height: 390 });
  await until(b, () => Math.abs(parseFloat(document.documentElement.style.getPropertyValue('--vvh')) - innerHeight) < 2);
  const landscape = await bounds(b);
  check('landscape phone keeps the magnified canvas and tools in view', landscape.fits && landscape.height > 250, JSON.stringify(landscape));
  if (process.env.CHALKBOARD_LAND_SHOT) await b.screenshot({ path: process.env.CHALKBOARD_LAND_SHOT });
  await b.setViewportSize(mobile.viewport);

  step('shared eraser');
  await loginJoin(b, base, 'chalk-b', '분필둘', query);
  await openBoard(b, true);
  await seeInk(b, centerLine);
  await stroke(b, center, center, true);
  await b.getByRole('button', { name: '지우개', exact: true }).tap();
  await stroke(b, [.46, .5], [.54, .5], true);
  const partialLine = [[.43, .5, true], [.5, .5, false], [.57, .5, true]];
  await Promise.all([seeInk(a, partialLine, true), seeInk(b, [[.3, .5, true], [.5, .5, false], [.7, .5, true]])]);
  check('a second member erases the middle of the first stroke with a finger and both ends survive', true);

  step('choose other areas and write together');
  await Promise.all([overview(a).click(), overview(b).tap()]);
  await Promise.all([stroke(a, [.01, .01], [.01, .01]), stroke(b, [.99, .99], [.99, .99], true)]);
  await b.getByRole('button', { name: '분필', exact: true }).tap();
  await Promise.all([
    stroke(a, [.01, .01], [.60, .01]),
    stroke(b, [.4, .99], [.99, .99], true),
  ]);
  const merged = [...partialLine, [.1, .004, true], [.9, .996, true]];
  await Promise.all([overview(a).click(), overview(b).tap()]);
  await Promise.all([seeInk(a, merged), seeInk(b, merged)]);
  if (process.env.CHALKBOARD_SHOT) await a.screenshot({ path: process.env.CHALKBOARD_SHOT });
  if (process.env.CHALKBOARD_PHONE_SHOT) await b.screenshot({ path: process.env.CHALKBOARD_PHONE_SHOT });
  check('concurrent marks from desktop and phone reach both boards', true);

  step('reopen and consent');
  await a.keyboard.press('Escape');
  await a.locator(surface).waitFor({ state: 'detached' });
  await openBoard(a, false);
  await seeInk(a, merged);
  const saved = await surfaceState();
  check('reopening shows the merged and partially erased drawing', saved.version > blank.version);
  const fixture = openDb(db);
  try { fixture.prepare("UPDATE users SET terms_version=NULL WHERE nickname=?").run('분필둘'); }
  finally { fixture.close(); }
  const rejected = await b.request.post(base + 'api/chalkboard', { data: { ...erase, requestId: 'chalk-test-stale-terms' } });
  check('a member whose terms are out of date cannot erase a mark',
    rejected.status() === 403 && (await rejected.json()).error === 'needs_consent' && (await surfaceState()).version === saved.version);
  check('no uncaught browser errors', !errors.length, errors.join(' | '));
} catch (err) {
  check('chalkboard scenario: ' + currentStep(), false, String(err.stack || err));
} finally {
  await browser?.close();
  await stopAll();
  dropDb(db);
}
process.exit(summary());
