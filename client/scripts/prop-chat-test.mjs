// Real shop rentals carried to the campfire; one signed-in page at a time.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { expect as playwrightExpect } from '@playwright/test';
import { CAMPFIRE, SHOP_STALL } from '../../server/dist/shared/protocol.js';
import { clientDir, dropDb, freshDb, join, launch, loginJoin, startServer, stopAll, teleport, until, waitHttp } from './lib/harness.mjs';

const expect = playwrightExpect.configure({ timeout: 20000 });
const port = Number(process.env.TEST_SERVER_PORT ?? 5196);
const base = `http://127.0.0.1:${port}/`;
const query = '?test=1&noguide=1&shadows=0&nosw=1';
const db = freshDb('prop-chat');
const layouts = [
  ['portrait', 390, 844, true], ['small portrait', 360, 640, true],
  ['landscape', 844, 390, true], ['tablet', 820, 1180, true], ['desktop', 1280, 720, false],
];

async function inspect(page, stage) {
  const report = await page.evaluate(() => {
    const rect = element => {
      const r = element.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    };
    const visible = element => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && element.getBoundingClientRect().width > 0;
    const overlap = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
    const chat = document.querySelector('#chat');
    const dock = document.querySelector('#prop-dock');
    const voice = document.querySelector('#voice-chip');
    const problems = [];
    if (!visible(dock) || !visible(document.querySelector('#return-lantern'))) problems.push('rented props unavailable');
    if (visible(dock) && overlap(rect(chat), rect(dock))) problems.push('rental dock overlaps the chat');
    if (visible(voice) && (overlap(rect(voice), rect(chat)) || overlap(rect(voice), rect(dock)))) problems.push('voice controls overlap chat or rentals');
    const controls = [...chat.querySelectorAll('input,button'), ...dock.querySelectorAll('button'), ...voice.querySelectorAll('button')].filter(visible);
    for (const control of controls) {
      const r = rect(control);
      const label = control.id || control.textContent;
      if (r.x < -1 || r.y < -1 || r.x + r.width > innerWidth + 1 || r.y + r.height > innerHeight + 1) problems.push(`${label} offscreen`);
      const target = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      if (!control.contains(target)) problems.push(`${label} covered by ${target?.id || target?.className || target?.tagName}`);
    }
    return { problems, chat: rect(chat), voice: visible(voice) ? rect(voice) : null, dock: visible(dock) ? rect(dock) : null };
  });
  if (process.env.VERBOSE) console.log(stage, JSON.stringify(report));
  assert.deepEqual(report.problems, [], `${stage}: ${JSON.stringify(report)}`);
}

async function rentProps(page) {
  const distance = Math.hypot(SHOP_STALL.x, SHOP_STALL.z);
  await teleport(page, { x: SHOP_STALL.x * (1 - 2 / distance), z: SHOP_STALL.z * (1 - 2 / distance) });
  await expect(page.locator('#action-btn')).toContainText('소품 가게 보기');
  await page.locator('#action-btn').click();
  for (const item of ['lantern', 'hat']) {
    await page.locator(`#shop-rent-${item}`).click();
    await until(page, item => window.__WORLDS_DEBUG__.m9.rentals.some(r => r.item === item), item);
  }
  await page.locator('#shop-close').click();
}

async function approachFire(page) {
  // Walk across the server's chat boundary through the real movement/collision code.
  await teleport(page, { x: CAMPFIRE.x, z: CAMPFIRE.z + CAMPFIRE.chatRadius + 3 });
  await expect(page.locator('#chat')).toBeHidden();
  const walk = await page.evaluate(({ x, z }) => window.__WORLDS_TEST__.simWalk(x, z + 8, 0.3), CAMPFIRE);
  assert(walk.reached, JSON.stringify(walk));
  await expect(page.locator('#chat')).toBeVisible();
}

let browser;
try {
  startServer(port, db, { SERVE_CLIENT: '1', WORLDS_CLIENT_DIST: process.env.TEST_CLIENT_DIST ?? resolve(clientDir, 'dist'), WORLDS_AUTH_MOCK: '1', PUBLIC_BASE_URL: base.slice(0, -1),
    TURN_KEY_ID: 'layout-fixture', TURN_KEY_API_TOKEN: 'layout-fixture', TURN_API_BASE: base.slice(0, -1) });
  await waitHttp(base + 'health');
  const clock = await fetch(base + 'api/test/shop/clock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ now: Date.parse('2026-12-05T12:30:00+09:00') }) });
  assert.equal(clock.status, 200);
  browser = await launch();
  let state;
  for (const [name, width, height, touch] of layouts) {
    const size = { width, height };
    const ctx = await browser.newContext({ viewport: size, screen: size, hasTouch: touch, isMobile: touch, deviceScaleFactor: 1, storageState: state, serviceWorkers: 'block' });
    await ctx.addInitScript(() => localStorage.setItem('worlds.graphics.quality', 'saver'));
    const p = await ctx.newPage();
    if (name === 'small portrait') {
      // The server still admits the member to the actual voice room; no peers or external ICE service are needed to test its HUD.
      await p.route('**/api/voice/ice?campfire=1', route => route.fulfill({ json: {
        relayOnly: true, iceServers: [{ urls: [`turn:127.0.0.1:${port}`], username: 'test', credential: 'test' }],
      } }));
    }
    if (!state) {
      await loginJoin(p, base, 'prop-chat', '모닥불이웃', query);
      await rentProps(p);
      state = await ctx.storageState();
    } else {
      await join(p, base, '', query);
    }
    await until(p, () => window.__WORLDS_DEBUG__.m9.rentals.length === 2);
    await approachFire(p);
    await inspect(p, name + ' open');
    if (name === 'small portrait') {
      await p.locator('#campfire-voice-btn').tap();
      await until(p, () => window.__WORLDS_DEBUG__.m4.voice?.state === 'in');
      await expect(p.locator('#voice-chip')).toBeVisible();
      await inspect(p, name + ' voice with two rentals');
    }
    await p.locator('#return-hat').click();
    await expect(p.locator('#return-hat')).toHaveText('반납할까요?');
    await inspect(p, name + ' return confirmation');
    const input = p.locator('#chat-input');
    await input.fill('모닥불 곁에서 이웃과 긴 이야기를 나누며 함께 빌린 소품을 바라보았습니다. '.repeat(3));
    if (touch) await p.locator('#chat-form button').tap();
    else await p.locator('#chat-form button').click();
    await expect(p.locator('#chat-log')).toContainText('긴 이야기를 나누며');
    await input.press('Escape');
    await inspect(p, name + ' with messages');

    await p.locator('#chat-collapse').click();
    await inspect(p, name + ' short log');
    await p.locator('#chat-fold').click();
    await expect(p.locator('#chat-pill')).toBeVisible();
    await inspect(p, name + ' folded');
    await p.locator('#chat-pill').click();
    await p.locator('#chat-collapse').click();

    await input.click();
    await expect(input).toBeFocused();
    const device = touch ? await ctx.newCDPSession(p) : null;
    async function viewportHeight(h) {
      await device.send('Emulation.setDeviceMetricsOverride', {
        width, height: h, screenWidth: width, screenHeight: height,
        screenOrientation: width > height ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 },
        mobile: true, deviceScaleFactor: 1,
      });
      await until(p, ({ h, landscape }) => Math.abs(parseFloat(document.documentElement.style.getPropertyValue('--vvh')) - h) < 1 &&
        document.body.classList.contains('phone-land') === landscape, { h, landscape: width > height && height < 600 });
    }
    if (device) await viewportHeight(Math.round(height * .55));
    await inspect(p, name + ' focused');
    if (name === 'small portrait') {
      await p.locator('#return-lantern').tap();
      await expect(p.locator('#return-lantern')).toHaveText('반납할까요?');
      await expect(input).toBeFocused();
      await inspect(p, name + ' focused return confirmation');
    }
    if (device) {
      await viewportHeight(height);
      await device.detach();
    }
    await input.press('Escape');
    await teleport(p, { x: 0, z: 8 });
    await expect(p.locator('#chat')).toBeHidden();
    await expect(p.locator('#return-hat')).toBeVisible();
    if (name === 'desktop') {
      await expect(p.locator('#return-hat')).toHaveText('반납');
      await p.locator('#return-hat').click();
      await expect(p.locator('#return-hat')).toHaveText('반납할까요?');
      await p.locator('#return-hat').click();
      await until(p, () => window.__WORLDS_DEBUG__.m9.rentals.length === 1);
      await approachFire(p);
      await expect(p.locator('#return-hat')).toHaveCount(0);
      await inspect(p, name + ' single remaining rental');
    }
    console.log(`PASS ${name} ${width}×${height}: open, messages, short log, folded, chat input and leaving the campfire`);
    await ctx.close();
  }
} finally {
  await browser?.close();
  await stopAll();
  dropDb(db);
}
