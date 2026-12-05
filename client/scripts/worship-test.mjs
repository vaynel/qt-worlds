// Isolated game server and real browser clients. Only the external YouTube transport is simulated.
import { join, loginJoin, desktop, mobile, check, dropDb, freshDb, launch, startServer, stopAll, summary, teleport, until, waitHttp } from './lib/harness.mjs';
import { WORSHIP_SITE } from '../../server/dist/shared/protocol.js';
import { openDb } from '../../server/dist/server/src/db.js';

const port = Number(process.env.TEST_SERVER_PORT ?? 5194);
const base = `http://127.0.0.1:${port}/`;
const query = '?test=1&noguide=1&shadows=0&time=16:00';
const db = freshDb('worship-' + port);
const front = { x: WORSHIP_SITE.x, z: WORSHIP_SITE.z + WORSHIP_SITE.fullVolumeRadius };
const sign = { x: WORSHIP_SITE.x - 3.7, z: WORSHIP_SITE.z + 3 };
const far = { x: WORSHIP_SITE.x, z: WORSHIP_SITE.z + WORSHIP_SITE.radius + 5 };
const active = (page) => page.evaluate(() => window.testPlayers.findLast(p => p.projector && !p.destroyed));
const defaults = ['zNfnWXIK-AE', 'RORNdYLe7LI', '2hpCeV0_tO4'];

// Land far enough into the next slot to distinguish a synchronized seek from
// playing at zero. Move any queued start by the same amount as the playlist.
function advancePastDefault(track) {
  if (track.id !== 0) throw new Error('Expected a default worship track');
  const elapsed = track.startedAt + track.durationSec * 1000 - Date.now() + 12_000;
  const fixture = openDb(db);
  try {
    fixture.transaction(() => {
      fixture.prepare('UPDATE worship_playlist_clock SET cycle_started_at = cycle_started_at - ? WHERE id = 1 AND paused_at IS NULL').run(elapsed);
      fixture.prepare('UPDATE worship_queue_start SET starts_at = starts_at - ? WHERE id = 1').run(elapsed);
    })();
  } finally { fixture.close(); }
}

function playingOnBoth(pages, videoId) {
  return Promise.all(pages.map(page => until(page, id =>
    window.testPlayers.some(p => p.projector && !p.destroyed && p.id === id && p.state === 1), videoId)));
}

// The camera follows the avatar. Aim the camera after each move so attenuating the sound
// and turning the screen out of view are exercised as two separate interactions.
async function faceScreen(page, position, yaw = 0, pitch = 0.16) {
  await page.evaluate(({ position, yaw, pitch }) => {
    const world = window.__WORLDS_TEST__;
    world.teleport(position.x, position.z);
    world.view(yaw, pitch);
  }, { position, yaw, pitch });
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
}

async function boxQuad(cdp, root, selector, box) {
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root, selector });
  if (!nodeId) throw new Error('Missing ' + selector);
  const { model } = await cdp.send('DOM.getBoxModel', { nodeId });
  return model[box];
}

// Bounding rectangles cannot distinguish a tilted surface from an upright widget.
// Compare Chromium's four transformed CSS corners with independently projected mesh vertices.
async function checkSurface(page, device, oblique) {
  const label = device + (oblique ? ' at an angle' : ' from the front');
  await until(page, () => document.querySelector('.worship-projector iframe') && window.testPlayers.some(p => !p.destroyed && p.state === 1));
  const expected = await page.evaluate(() => {
    const world = window.__WORLDS_TEST__;
    return world.worshipSurface().flatMap(({ x, y, z }) => {
      const point = world.libraryScreen(x, y, z);
      return [point.x, point.y];
    });
  });
  const cdp = await page.context().newCDPSession(page);
  let projected, border;
  try {
    const { root } = await cdp.send('DOM.getDocument');
    projected = await boxQuad(cdp, root.nodeId, '.worship-projector iframe', 'content');
    border = await boxQuad(cdp, root.nodeId, '.worship-projector', 'border');
  } finally { await cdp.detach(); }
  const delta = (quad, target) => Math.max(...[0, 2, 4, 6].map(i => Math.hypot(quad[i] - target[i], quad[i + 1] - target[i + 1])));
  const error = delta(projected, expected);
  check(label + ': all four video corners lie on the physical projection cloth', error < 2, error.toFixed(2) + ' CSS px');
  if (oblique) {
    const left = Math.hypot(expected[6] - expected[0], expected[7] - expected[1]);
    const right = Math.hypot(expected[4] - expected[2], expected[5] - expected[3]);
    check(label + ': camera produces visible perspective foreshortening', Math.abs(left - right) > 8);
  }
  const nativeRatio = await page.locator('.worship-projector iframe').evaluate(frame => frame.clientWidth / frame.clientHeight);
  check(label + ': wide player fills the cloth without a separate control strip',
    Math.abs(nativeRatio - 16 / 9) < 0.02 && delta(border, projected) < 2 &&
    !await page.locator('.worship-projector .worship-controls:visible, .worship-projector button:visible, .worship-projector a:visible').count());
}

async function checkBoardPlayer(page, device, before) {
  await until(page, () => {
    const frame = document.querySelector('.worship-projector iframe');
    if (!frame || !document.querySelector('[data-worship-queue]')) return false;
    const rect = frame.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 &&
      document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === frame;
  });
  const current = await active(page);
  check(device + ': the board exposes the same playing video at its center',
    current?.state === 1 && current.instance === before?.instance && current.volume > 0);
}

async function stubYouTube(context) {
  // Preserve the real iframe element and its origin/CSP while isolating tests from ads, buffering and network outages.
  await context.route('https://www.youtube-nocookie.com/embed/**', route => route.fulfill({ contentType: 'text/html', body: '<main>YouTube player fixture</main>' }));
  await context.addInitScript(() => {
    window.testPlayers = [];
    window.YT = { Player: class {
      constructor(frame, { events }) {
        this.frame = frame;
        this.events = events;
        const url = new URL(frame.src);
        this.info = {
          id: url.pathname.split('/').pop(), offset: Number(url.searchParams.get('start')),
          volume: 100, state: -1, destroyed: false, instance: window.testPlayers.length,
          projector: !!frame.closest('.worship-projector'), pauses: 0, loads: 0,
        };
        window.testPlayers.push(this.info);
        setTimeout(() => events.onReady({ target: this }), 0);
      }
      getPlayerState() { return this.info.state; }
      getDuration() { return 120; }
      getCurrentTime() { return this.info.offset + (this.info.state === 1 ? (performance.now() - this.info.playedAt) / 1000 : 0); }
      getIframe() { return this.frame; }
      playVideo() {
        if (this.info.state === 1) return;
        this.info.playedAt = performance.now();
        this.info.state = 1;
        this.events.onStateChange?.({ target: this, data: 1 });
      }
      pauseVideo() {
        this.info.pauses++;
        this.info.offset = this.getCurrentTime();
        this.info.state = 2;
        this.events.onStateChange?.({ target: this, data: 2 });
      }
      seekTo(seconds) { this.info.offset = seconds; this.info.playedAt = performance.now(); }
      loadVideoById(options) {
        this.info.loads++;
        this.info.id = options.videoId;
        this.seekTo(options.startSeconds);
        this.playVideo();
      }
      mute() { this.info.muted = true; }
      unMute() { this.info.muted = false; }
      setVolume(volume) { this.info.volume = volume; }
      destroy() { this.info.destroyed = true; this.frame.remove(); }
    }};
  });
}

let browser;
try {
  startServer(port, db, { SERVE_CLIENT: '1', WORLDS_AUTH_MOCK: '1', WORLDS_ADMIN_EMAILS: 'mock-worship-mod@example.test' });
  await waitHttp(base + 'health');
  browser = await launch();
  const guest = await browser.newContext(mobile);
  const member = await browser.newContext(desktop);
  await Promise.all([stubYouTube(guest), stubYouTube(member)]);
  const g = await guest.newPage();
  const m = await member.newPage();
  await Promise.all([join(g, base, '손님', query), loginJoin(m, base, 'worship-a', '찬양신청', query)]);
  const account = await (await m.request.get(base + 'api/me')).json();
  check('the requester is a consenting ordinary member', account.user?.nickname === '찬양신청' && !account.admin && !account.needsConsent);
  check('no player at the plaza', !await active(g) && !await active(m));
  await Promise.all([faceScreen(g, front), faceScreen(m, front)]);
  await g.locator('.worship-listen').first().waitFor();
  check('first-time guest is told before the YouTube frame loads', !await active(g) && await g.locator('iframe').count() === 0);
  await g.locator('.worship-listen').first().click();
  for (const p of [g, m]) await until(p, () => window.testPlayers.some(s => !s.destroyed && s.state === 1 && s.volume > 0));
  const full = (await active(g)).volume;
  const serverState = await (await g.request.get(base + 'api/worship')).json();
  check('both listeners start with the first default worship song', serverState.current.id === 0 &&
    serverState.current.videoId === defaults[0] && (await active(g)).id === defaults[0] && (await active(m)).id === defaults[0]);
  for (const [page, device] of [[g, 'phone'], [m, 'desktop']]) {
    await checkSurface(page, device, false);
    await faceScreen(page, { x: WORSHIP_SITE.x + 6.5, z: WORSHIP_SITE.z + 4 }, 0.92, 0.18);
    await checkSurface(page, device, true);
    await faceScreen(page, front);
  }
  await faceScreen(g, front, Math.PI);
  await until(g, () => document.querySelector('.worship-projector')?.hidden && !document.querySelector('.worship-projector iframe'));
  check('turning away within earshot never creates a detached player', !await active(g));
  await faceScreen(g, front);
  await until(g, () => window.testPlayers.some(p => !p.destroyed && p.state === 1));
  const middle = { x: front.x, z: WORSHIP_SITE.z + (WORSHIP_SITE.radius + WORSHIP_SITE.fullVolumeRadius) / 2 };
  await faceScreen(g, middle);
  await until(g, max => window.testPlayers.some(s => !s.destroyed && s.volume > 0 && s.volume < max), full);
  check('walking away reduces the player volume', (await active(g)).volume < full);
  await checkSurface(g, 'phone at half range', false);
  await teleport(g, far);
  await until(g, () => !window.testPlayers.some(s => !s.destroyed) && !document.querySelector('iframe'));
  check('outside the radius releases the guest player while the other listener continues', (await active(m)).state === 1);
  await faceScreen(g, front);
  await until(g, () => window.testPlayers.some(s => !s.destroyed && s.state === 1));
  check('returning to the screen rejoins the current song', (await active(g)).id === serverState.current.videoId);
  const readTime = (p) => p.evaluate(() => {
    const info = window.testPlayers.findLast(s => !s.destroyed);
    return info ? info.offset + (performance.now() - info.playedAt) / 1000 : null;
  });
  const state = await (await g.request.get(base + 'api/worship')).json();
  check('returning listener seeks to the server playback position', Math.abs((await readTime(g)) - (state.now - state.current.startedAt) / 1000) < 6);
  // Approach the physical sign, open it with the normal world action, then submit a YouTube link.
  await teleport(m, sign);
  const openQueue = m.locator('#action-btn').filter({ hasText: /찬양/ });
  await openQueue.waitFor();
  const listeners = [m, g];
  const before = await Promise.all(listeners.map(active));
  await openQueue.click();
  await checkBoardPlayer(m, 'desktop', before[0]);
  const queue = m.locator('[data-worship-queue]');
  const skip = queue.locator('[data-worship-skip]');
  const heading = queue.locator('.worship-current-heading');
  check('the board labels the default and its shared skip action', (await heading.innerText()).includes('기본 찬양') &&
    await skip.isVisible() && (await skip.innerText()).includes('모두'));
  await queue.locator('.worship-url').fill('https://youtu.be/WorshipTest');
  await queue.getByRole('button', { name: '영상 확인', exact: true }).click();
  await queue.getByRole('button', { name: '신청하기', exact: true }).waitFor();
  check('the preview is muted while the original projector keeps playing',
    await m.evaluate(() => window.testPlayers.some(p => !p.projector && p.id === 'WorshipTest' && p.muted)) &&
    (await active(m))?.state === 1);
  await queue.getByRole('button', { name: '신청하기', exact: true }).click();
  await until(m, () => document.querySelector('.worship-current')?.textContent && document.querySelector('[data-worship-queue] [role=status]')?.textContent.includes('신청했어요'), null, 20000);
  const guestPoll = await g.waitForResponse(async res =>
    res.url() === base + 'api/worship' && res.ok() && (await res.json()).queue.some(t => t.videoId === 'WorshipTest'));
  const shared = await guestPoll.json();
  check('the next request is on the board while the current track keeps its start time',
    await queue.locator('.worship-tracks').getByText('테스트 찬양').isVisible() &&
    shared.current.videoId === defaults[0] && shared.current.startedAt === serverState.current.startedAt);
  await queue.getByRole('button', { name: '닫기', exact: true }).click();
  const after = await Promise.all(listeners.map(active));
  for (const [i, listener] of ['requester', 'guest'].entries()) {
    const a = after[i], b = before[i];
    check(listener + ' keeps playing through preview, submit and board close',
      b?.state === 1 && a?.state === 1 && a.id === defaults[0] && a.volume > 0 &&
      a.instance === b.instance && a.pauses === b.pauses && a.loads === b.loads);
  }
  await openQueue.click();
  await skip.click();
  await playingOnBoth(listeners, 'WorshipTest');
  check('a member skips the shared default and both listeners hear the queued request', (await active(g)).id === (await active(m)).id &&
    (await heading.innerText()).includes('내 신청곡') && await skip.isVisible());
  await queue.getByRole('button', { name: '내 기기에서 상영 끄기' }).click();
  await queue.getByRole('button', { name: '닫기', exact: true }).click();
  await until(m, () => !window.testPlayers.some(p => !p.destroyed));
  check('the request board can turn off this device while guests keep listening', (await active(g)).state === 1);
  await openQueue.click();
  await queue.getByRole('button', { name: '내 기기에서 상영 켜기' }).click();
  await until(m, () => window.testPlayers.some(p => !p.destroyed && p.state === 1 && p.id === 'WorshipTest'));
  check('the request board returns the listener to the current song', (await active(m)).id === (await active(g)).id);
  await faceScreen(g, sign, -0.8);
  const guestPlayer = await active(g);
  await g.locator('#action-btn').filter({ hasText: /찬양/ }).click();
  await checkBoardPlayer(g, 'phone', guestPlayer);
  const guestBoard = g.locator('[data-worship-queue]');
  check('a guest has no shared skip control on a requested song', !await guestBoard.locator('[data-worship-skip]').isVisible());
  check('visitor cannot submit to the shared queue', (await g.request.post(base + 'api/worship/queue', { data: { url: defaults[0], durationSec: 370, requestId: 'guest-request' } })).status() === 401);
  await openQueue.click();
  await skip.click();
  // After a request, resume at song two, naturally advance to three and wrap to one.
  for (const id of [defaults[1], defaults[2], defaults[0]]) {
    await playingOnBoth(listeners, id);
    const snapshot = await (await g.request.get(base + 'api/worship')).json();
    const times = await Promise.all(listeners.map(readTime));
    const expected = (snapshot.now - snapshot.current.startedAt) / 1000;
    check('both listeners play default song ' + (defaults.indexOf(id) + 1) + ' at the shared position',
      snapshot.current.id === 0 && snapshot.current.videoId === id && times.every(t => Math.abs(t - expected) < 6) &&
      await queue.locator('.worship-current').textContent() === snapshot.current.title);
    if (id !== defaults[0]) advancePastDefault(snapshot.current);
  }
  const headers = { origin: new URL(base).origin };
  const beforeSkip = (await (await g.request.get(base + 'api/worship')).json()).current;
  check('a guest cannot skip even an unrequested default', !await guestBoard.locator('[data-worship-skip]').isVisible() &&
    (await g.request.post(base + 'api/worship/skip', { headers, data: beforeSkip })).status() === 401);
  await skip.click();
  await playingOnBoth(listeners, defaults[1]);
  check('a member can advance the default playlist when there are no requests', (await active(g)).id === defaults[1]);

  // A second regular account queues another song. Exercise cancellation and
  // permissions on the first member's board, while the guest watches playback.
  const other = await browser.newContext();
  await other.request.get(base + 'api/auth/google/start?remember=1&hint=worship-b', { failOnStatusCode: true });
  await other.request.post(base + 'api/me/nickname', { headers, failOnStatusCode: true, data: { nickname: '다른신청자', agree: true } });
  await other.request.post(base + 'api/worship/queue', { headers, failOnStatusCode: true, data: { url: defaults[0], requestId: 'other-default-request' } });
  const waiting = await (await m.request.post(base + 'api/worship/queue', { headers, failOnStatusCode: true,
    data: { url: defaults[2], requestId: 'own-waiting-request' } })).json();
  const cancel = queue.locator('.worship-tracks li').filter({ hasText: waiting.queue[1].title }).getByRole('button', { name: '취소' });
  await cancel.click();
  await cancel.waitFor({ state: 'hidden' });
  const afterCancel = await (await g.request.get(base + 'api/worship')).json();
  check('canceling a waiting request preserves the current slot and the other request', afterCancel.current.startedAt === waiting.current.startedAt &&
    afterCancel.queue.length === 1 && afterCancel.queue[0].id === waiting.queue[0].id);
  await skip.click();
  await playingOnBoth(listeners, defaults[0]);
  const otherSong = (await (await m.request.get(base + 'api/worship')).json()).current;
  check('a member cannot skip another member’s playing request', otherSong.id === waiting.queue[0].id && !otherSong.mine &&
    (await heading.innerText()).endsWith('· 신청곡') &&
    !await skip.isVisible() && (await m.request.post(base + 'api/worship/skip', { headers, data: otherSong })).status() === 403);
  await other.close();
  await guest.close();

  const admin = await browser.newContext(desktop);
  await stubYouTube(admin);
  const moderator = await admin.newPage();
  await loginJoin(moderator, base, 'worship-mod', '상영지기', query);
  await faceScreen(moderator, sign, -0.8);
  await moderator.locator('#action-btn').filter({ hasText: /찬양/ }).click();
  const adminBoard = moderator.locator('[data-worship-queue]');
  await adminBoard.getByText(otherSong.title, { exact: true }).waitFor();
  await adminBoard.locator('[data-worship-skip]').click();
  await playingOnBoth([m, moderator], defaults[2]);
  check('an admin can still skip someone else’s request for all listeners', (await active(m)).id === defaults[2]);
} catch (err) {
  check('worship browser scenario completed', false, String(err.stack || err));
} finally {
  await browser?.close();
  await stopAll();
  dropDb(db);
}
process.exit(summary());
