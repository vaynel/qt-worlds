// Isolated game server and real browser clients. Only the external YouTube transport is simulated.
import { join, loginJoin, desktop, mobile, check, dropDb, freshDb, launch, startServer, stopAll, summary, teleport, until, waitHttp } from './lib/harness.mjs';
import { WORSHIP_SITE } from '../../server/dist/shared/protocol.js';

const port = Number(process.env.TEST_SERVER_PORT ?? 5194);
const base = `http://127.0.0.1:${port}/`;
const query = '?test=1&noguide=1&shadows=0&time=16:00';
const db = freshDb('worship');
const front = { x: WORSHIP_SITE.x, z: WORSHIP_SITE.z + WORSHIP_SITE.fullVolumeRadius };
const far = { x: WORSHIP_SITE.x, z: WORSHIP_SITE.z + WORSHIP_SITE.radius + 5 };
const active = (page) => page.evaluate(() => window.testPlayers.findLast(p => !p.destroyed));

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
        this.info = { id: url.pathname.split('/').pop(), offset: Number(url.searchParams.get('start')), volume: 100, state: -1, destroyed: false };
        window.testPlayers.push(this.info);
        setTimeout(() => events.onReady({ target: this }), 0);
      }
      getPlayerState() { return this.info.state; }
      getDuration() { return 120; }
      getCurrentTime() { return this.info.offset + (this.info.state === 1 ? (performance.now() - this.playedAt) / 1000 : 0); }
      getIframe() { return this.frame; }
      playVideo() {
        if (this.info.state === 1) return;
        this.playedAt = performance.now();
        this.info.state = 1;
        this.events.onStateChange?.({ target: this, data: 1 });
      }
      seekTo(seconds) { this.info.offset = seconds; this.playedAt = performance.now(); }
      loadVideoById(options) {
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
  startServer(port, db, { SERVE_CLIENT: '1', WORLDS_AUTH_MOCK: '1' });
  await waitHttp(base + 'health');
  browser = await launch();
  const guest = await browser.newContext(mobile);
  const member = await browser.newContext(desktop);
  await Promise.all([stubYouTube(guest), stubYouTube(member)]);
  const g = await guest.newPage();
  const m = await member.newPage();
  await Promise.all([join(g, base, '손님', query), loginJoin(m, base, 'worship-a', '찬양신청', query)]);
  check('no player at the plaza', !await active(g) && !await active(m));
  await Promise.all([teleport(g, front), teleport(m, front)]);
  await g.locator('.worship-listen').first().waitFor();
  check('first-time guest is told before the YouTube frame loads', !await active(g) && await g.locator('iframe').count() === 0);
  await g.locator('.worship-listen').first().click();
  for (const p of [g, m]) await until(p, () => window.testPlayers.some(s => !s.destroyed && s.state === 1 && s.volume > 0));
  const full = (await active(g)).volume;
  const serverState = await (await g.request.get(base + 'api/worship')).json();
  check('both listeners join the same song', (await active(g)).id === serverState.current.videoId && (await active(m)).id === serverState.current.videoId);
  const middle = { x: front.x, z: WORSHIP_SITE.z + (WORSHIP_SITE.radius + WORSHIP_SITE.fullVolumeRadius) / 2 };
  await teleport(g, middle);
  await until(g, max => window.testPlayers.some(s => !s.destroyed && s.volume > 0 && s.volume < max), full);
  check('walking away reduces the player volume', (await active(g)).volume < full);
  await teleport(g, far);
  await until(g, () => !window.testPlayers.some(s => !s.destroyed) && !document.querySelector('iframe'));
  check('outside the radius releases the guest player while the other listener continues', (await active(m)).state === 1);
  await teleport(g, front);
  await until(g, () => window.testPlayers.some(s => !s.destroyed && s.state === 1));
  check('returning to the screen rejoins the current song', (await active(g)).id === serverState.current.videoId);
  const readTime = (p) => p.evaluate(() => {
    const info = window.testPlayers.findLast(s => !s.destroyed);
    return info?.offset;
  });
  const state = await (await g.request.get(base + 'api/worship')).json();
  check('returning listener seeks to the server playback position', Math.abs((await readTime(g)) - (state.now - state.current.startedAt) / 1000) < 6);
  // Approach the physical sign, open it with the normal world action, then submit a YouTube link.
  await teleport(m, { x: WORSHIP_SITE.x - 3.7, z: WORSHIP_SITE.z + 3 });
  const openQueue = m.locator('#action-btn').filter({ hasText: /찬양/ });
  await openQueue.click();
  const queue = m.locator('[data-worship-queue]');
  await queue.locator('.worship-url').fill('https://youtu.be/WorshipTest');
  await queue.getByRole('button', { name: '영상 확인', exact: true }).click();
  await queue.getByRole('button', { name: '신청하기', exact: true }).click();
  await until(m, () => document.querySelector('.worship-current')?.textContent && document.querySelector('[data-worship-queue] [role=status]')?.textContent.includes('신청했어요'), null, 20000);
  await until(g, () => window.testPlayers.some(s => !s.destroyed && s.id === 'WorshipTest'));
  check('a guest hears a member request through the shared queue', (await active(g)).id === 'WorshipTest');
  check('visitor cannot submit to the shared queue', (await g.request.post(base + 'api/worship/queue', { data: { url: 'FKl_HuAfr7I', durationSec: 343, requestId: 'guest-request' } })).status() === 401);
} catch (err) {
  check('worship browser scenario completed', false, String(err.stack || err));
} finally {
  await browser?.close();
  await stopAll();
  dropDb(db);
}
process.exit(summary());
