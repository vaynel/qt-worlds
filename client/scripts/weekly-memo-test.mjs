// 나의 서재 → 한 주 돌아보기. A single browser page at a time on an isolated, built server.
// Build client and server, then run node client/scripts/weekly-memo-test.mjs.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { expect as playwrightExpect, request } from '@playwright/test';
import { MEDITATION_PLACE, kstDateOf } from '../../server/dist/shared/protocol.js';
import { clientDir, dropDb, freshDb, join, launch, openSettings, startServer, stopAll, teleport, until, waitHttp } from './lib/harness.mjs';

const expect = playwrightExpect.configure({ timeout: 30000 });
const port = Number(process.env.TEST_SERVER_PORT ?? 5196);
const base = `http://127.0.0.1:${port}/`;
const endpoint = 'api/library/weekly-memo';
const query = '?at=library&test=1&noguide=1&nosw=1&shadows=0';
const db = freshDb('weekly-memo');
const clients = [];
let browser;

async function post(client, path, data) {
  const response = await client.post(path, { data });
  assert(response.ok(), `POST ${path}: ${response.status()} ${await response.text()}`);
  return response.json();
}

async function account(hint, nickname) {
  const client = await request.newContext({ baseURL: base });
  clients.push(client);
  await client.get(`api/auth/google/start?hint=${hint}`);
  await post(client, 'api/me/nickname', { nickname, agree: true });
  return client;
}

async function enter(client) {
  const context = await browser.newContext({
    storageState: await client.storageState(), viewport: { width: 720, height: 540 }, serviceWorkers: 'block',
  });
  await context.addInitScript(() => localStorage.setItem('worlds.graphics.quality', 'saver'));
  const page = await context.newPage();
  await join(page, base, '', query);
  return page;
}

async function openShelf(page) {
  const action = page.locator('#action-btn');
  await teleport(page, await page.evaluate(() => window.__WORLDS_TEST__.libraryDoor()));
  await expect(action).toContainText('도서관에 들어가기');
  await action.click();
  await until(page, () => window.__WORLDS_DEBUG__.la.inLibrary === true);
  await teleport(page, await page.evaluate(() => window.__WORLDS_TEST__.library().fronts.testimony));
  await expect(action).toContainText('책장 보기');
  await action.click();
  await page.locator('#lib-mine').click();
  await page.locator('#lib-mine-week').click();
}

try {
  startServer(port, db, { SERVE_CLIENT: '1', WORLDS_CLIENT_DIST: resolve(clientDir, 'dist'), WORLDS_AUTH_MOCK: '1', PUBLIC_BASE_URL: base.slice(0, -1) });
  await waitHttp(base + 'health');
  const guest = await fetch(base + endpoint);
  assert.equal(guest.status, 401);
  const owner = await account('weekly-owner', '메모이웃');
  const other = await account('weekly-other', '노을이웃');
  const current = (await (await owner.get(endpoint)).json()).currentWeek;
  const oldWeek = kstDateOf(Date.parse(`${current}T12:00:00+09:00`) - 14 * 86_400_000);
  const note = (client, date, meditation, extras = {}) =>
    post(client, 'api/wordbook/meditations', { date, place: MEDITATION_PLACE, meditation, ...extras });

  const fullText = '오늘 읽은 말씀을 마음에 담아 천천히 생각해 보았습니다. '.repeat(5) + '마지막에 떠올린 구절입니다.';
  const publicNote = await note(owner, oldWeek, fullText, { feeling: '마음에 평안이 찾아왔어요.', application: '먼저 따뜻한 안부를 물을게요.' });
  const groupNote = await note(owner, current, '함께 읽은 말씀을 기억해요.');
  const group = await post(owner, 'api/groups', { name: '주간말씀모임' });
  const publicLantern = await post(owner, 'api/lanterns', { meditationId: publicNote.id, visibility: 'public', anonymous: true });
  const groupLantern = await post(owner, 'api/lanterns', { meditationId: groupNote.id, visibility: 'group', groupId: group.id });
  const privateAddition = '나중에 혼자만 적은 기도입니다.';
  const edit = await owner.patch(`api/wordbook/meditations/${groupNote.id}`, { data: { meditation: `${groupNote.meditation} ${privateAddition}` } });
  assert.equal(edit.status(), 200);
  assert.equal((await other.get(`api/lanterns/${groupLantern.id}`)).status(), 404);

  const title = '이번 주 감사했던 새벽';
  await post(owner, 'api/library/stories', { title, visibility: 'private', parts: ['늦은 밤 이웃이 남긴 따뜻한 안부를 읽었어요.', '그날 읽은 말씀이 다시 생각났어요.', '저도 먼저 안부를 전하고 싶습니다.'] });
  const diary = await post(owner, 'api/diary', { lines: ['오래 기억하고 싶은 하루예요.'], visibility: 'private' });
  const otherText = '노을이웃의 다른 주에 적은 비공개 묵상';
  await note(other, oldWeek, otherText);

  const isolated = await other.get(endpoint + '?week=' + oldWeek);
  assert.equal(isolated.status(), 200);
  assert.match(isolated.headers()['cache-control'], /no-store/);
  const otherRecords = (await isolated.json()).days.flatMap(day => day.meditations);
  assert.deepEqual(otherRecords.map(entry => entry.meditation), [otherText]);
  console.log('PASS guest denial and separate account histories');

  browser = await launch();
  const p = await enter(owner);
  await openShelf(p);
  const week = p.locator('#lib-week');
  const prev = p.locator('#lib-week-prev');
  const next = p.locator('#lib-week-next');
  await expect(week.locator('[data-kind="meditation"]')).toContainText('함께 읽은 말씀을 기억해요.');
  await expect(next).toBeDisabled();
  const lanterns = week.locator('[data-kind="lantern"]');
  await expect(lanterns).toHaveCount(2);
  await expect(lanterns.filter({ hasText: '모두에게 익명으로' })).toHaveCount(1);
  const groupEntry = lanterns.filter({ hasText: '모임에 나눴어요' });
  await groupEntry.locator('summary').click();
  await expect(groupEntry.locator('.lib-week-lantern-text')).toContainText(groupNote.meditation);
  await expect(groupEntry).not.toContainText(privateAddition);
  await expect(week.locator('[data-kind="diary"]')).toContainText(diary.title);
  const story = week.locator('[data-kind="story"]').getByText(title, { exact: true });
  await story.click();
  await expect(p.locator('#lib-back')).toBeVisible();
  await p.locator('#lib-back').click();
  await expect(week.locator('[data-kind="story"]')).toContainText(title);
  console.log('PASS shelf opens the current week with its private books and two sharing audiences');

  await prev.click();
  const oldDay = week.locator(`.lib-week-day[data-date="${oldWeek}"]`);
  await expect(oldDay).toContainText(fullText);
  await expect(oldDay).toContainText('마음에 평안이 찾아왔어요.');
  await expect(oldDay).toContainText('먼저 따뜻한 안부를 물을게요.');
  await expect(oldDay).not.toContainText(otherText);
  await expect(oldDay.locator('[data-kind="lantern"]')).toHaveCount(0);
  await expect(prev).toBeDisabled();

  await p.setViewportSize({ width: 390, height: 844 });
  await p.locator('#lib-mine-week').scrollIntoViewIfNeeded();
  await expect(p.locator('#lib-mine-week')).toBeInViewport();
  await prev.scrollIntoViewIfNeeded();
  for (const id of ['#lib-week-prev', '#lib-week-current', '#lib-week-next']) {
    await expect(p.locator(id)).toBeInViewport();
  }
  assert(await oldDay.evaluate(day => {
    const root = document.documentElement;
    const panel = day.closest('#lib-week');
    const fits = box => box.scrollWidth <= box.clientWidth + 1;
    return fits(root) && fits(panel) && [...day.querySelectorAll('.book-field-text')].every(fits);
  }), 'the weekly memo and full personal text fit a 390px viewport');
  console.log('PASS mobile-width weekly tabs, controls and full-length text fit the viewport');
  await next.click();
  await expect(lanterns).toHaveCount(2);
  assert.equal((await owner.delete(`api/lanterns/${publicLantern.id}`)).status(), 200);
  const removed = lanterns.filter({ hasText: '모두에게 익명으로' });
  await removed.locator('summary').click();
  await expect(removed).toContainText('지금은 읽을 수 없는 등불이에요.');
  await expect(removed).not.toContainText(fullText);
  console.log('PASS lantern reads the shared snapshot and respects withdrawal while the week is open');
  console.log('PASS week navigation preserves full meditation fields and separates QT and sharing dates');

  // Let a real old-week response arrive after navigating to another tab.
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const delayedUrl = base + endpoint + '?week=' + oldWeek;
  await p.route(delayedUrl, async route => {
    const result = await route.fetch();
    await gate;
    await route.fulfill({ response: result });
  }, { times: 1 });
  const pending = p.waitForRequest(delayedUrl);
  await prev.click();
  await pending;
  const arrived = p.waitForResponse(delayedUrl);
  try {
    await p.locator('#lib-mine-stories').click();
  } finally {
    release();
  }
  await (await arrived).finished();
  await expect(p.locator('#lib-mine-stories')).toHaveAttribute('aria-pressed', 'true');
  await expect(week).toHaveCount(0);
  console.log('PASS delayed weekly response preserves the newly selected tab');
  await p.context().close();

  const second = await enter(other);
  await openSettings(second, 'footprints');
  await second.locator('#footprints-mine').click();
  await second.locator('#lib-mine-week').click();
  await expect(second.locator('#lib-week-empty')).toBeVisible();
  await second.locator('#lib-week-prev').click();
  await expect(second.locator('#lib-week')).toContainText(otherText);
  await expect(second.locator('#lib-week')).not.toContainText(fullText);
  await second.locator('#lib-week-current').click();
  await expect(second.locator('#lib-week-empty')).toBeVisible();
  console.log('PASS settings opens the second member’s empty week and their own earlier record');
} finally {
  await browser?.close();
  for (const client of clients) await client.dispose();
  await stopAll();
  dropDb(db);
}
