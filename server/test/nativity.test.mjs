// 🌟 성탄 이야기: the scene schedule (KST, every year), the daily-word reading plan
// (valid references, end-aligned week 4, curated pool outside the window), the
// scripture cards, and the per-scene notices (once per scene per account, at a
// humane hour, pref off → none, visible → toast only, one broadcast per scene).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createECDH } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import webpush from 'web-push';
import {
  adventStartDay,
  NATIVITY_CARD_IDS,
  NATIVITY_NOTICES,
  NATIVITY_PLAN_LENGTHS,
  nativityCardAt,
  nativityClock,
  nativityNoticeDue,
  nativityPlanSlot,
  nativitySceneAt,
} from '../dist/shared/nativity.js';
import { DailyWord } from '../dist/server/src/dailyWord.js';
import { openDb } from '../dist/server/src/db.js';
import { PushService } from '../dist/server/src/push.js';

const DAY = 86_400_000;
const kst = (iso) => Date.parse(`${iso}+09:00`);
const dateOf = (day) => new Date(day * DAY).toISOString().slice(0, 10);
const dw = new DailyWord();
const pool = new DailyWord(undefined, undefined, null);

test('first Sunday of Advent: a Sunday between Nov 27 and Dec 3, four Sundays before Christmas', () => {
  const expected = { 2023: '2023-12-03', 2024: '2024-12-01', 2025: '2025-11-30', 2026: '2026-11-29', 2027: '2027-11-28', 2028: '2028-12-03', 2029: '2029-12-02', 2030: '2030-12-01' };
  for (const [y, iso] of Object.entries(expected)) {
    const d = adventStartDay(Number(y));
    assert.equal(dateOf(d), iso, `year ${y}`);
    assert.equal(new Date(d * DAY).getUTCDay(), 0);
  }
});

test('scene schedule in biblical order, every year 2025–2030', () => {
  for (let y = 2025; y <= 2030; y++) {
    const first = adventStartDay(y);
    const at = (day, hm = '12:00') => kst(`${dateOf(day)}T${hm}:00`);
    assert.equal(nativityClock(at(first - 1, '23:59')), null, `${y}: Saturday before Advent`);
    assert.equal(nativitySceneAt(at(first, '00:00')), 'annunciation');
    assert.equal(nativitySceneAt(at(first + 6, '23:59')), 'annunciation');
    assert.equal(nativitySceneAt(at(first + 7, '00:00')), 'visitation');
    assert.equal(nativitySceneAt(at(first + 14)), 'journey');
    assert.equal(nativitySceneAt(at(first + 20, '23:59')), 'journey');
    assert.equal(nativitySceneAt(at(first + 21)), 'noroom');
    assert.equal(nativitySceneAt(kst(`${y}-12-24T17:59:00`)), 'noroom');
    assert.equal(nativitySceneAt(kst(`${y}-12-24T18:00:00`)), 'birth');
    assert.equal(nativitySceneAt(kst(`${y}-12-24T23:59:00`)), 'birth');
    assert.equal(nativitySceneAt(kst(`${y}-12-25T00:00:00`)), 'shepherds');
    assert.equal(nativitySceneAt(kst(`${y}-12-26T00:00:00`)), 'magi');
    assert.equal(nativitySceneAt(kst(`${y + 1}-01-05T23:59:00`)), 'magi');
    assert.equal(nativitySceneAt(kst(`${y + 1}-01-06T00:00:00`)), 'epiphany');
    assert.equal(nativitySceneAt(kst(`${y + 1}-01-06T23:59:00`)), 'epiphany');
    assert.equal(nativityClock(kst(`${y + 1}-01-07T00:00:00`)), null, `${y}: Jan 7`);
    assert.equal(nativityClock(kst(`${y}-07-01T12:00:00`)), null);
    // Week 4 holds Dec 24 and is 1..7 days long; the magi travel 11 days.
    const w4 = nativityClock(kst(`${y}-12-24T10:00:00`));
    assert.ok(w4.sceneDays >= 1 && w4.sceneDays <= 7 && w4.sceneDay === w4.sceneDays - 1, `${y}: week 4 ${w4.sceneDay}/${w4.sceneDays}`);
    const m = nativityClock(kst(`${y + 1}-01-05T10:00:00`));
    assert.equal(m.sceneDays, 11);
    assert.equal(m.sceneDay, 10);
    assert.equal(m.year, y, 'January belongs to the previous Advent');
  }
  // UTC midnight is 09:00 KST: the scene follows the KST date.
  assert.equal(nativitySceneAt(Date.UTC(2026, 11, 24, 8, 59)), 'noroom');
  assert.equal(nativitySceneAt(Date.UTC(2026, 11, 24, 9, 0)), 'birth');
});

test('cards: week 2 shows Joseph\'s dream at night, the visitation by day', () => {
  assert.equal(nativityCardAt(kst('2026-12-07T23:00:00')), 'dream');
  assert.equal(nativityCardAt(kst('2026-12-07T03:00:00')), 'dream');
  assert.equal(nativityCardAt(kst('2026-12-07T12:00:00')), 'visitation');
  assert.equal(nativityCardAt(kst('2026-12-24T20:00:00')), 'birth');
  assert.equal(nativityCardAt(kst('2027-01-06T12:00:00')), 'epiphany');
  assert.equal(nativityCardAt(kst('2027-01-07T12:00:00')), null);
});

test('plan and cards: every reference valid with the real data', () => {
  assert.deepEqual(dw.nativityErrors, []);
  for (const id of NATIVITY_CARD_IDS) {
    const c = dw.nativityCard(id);
    assert.ok(c && c.verses.length > 0 && c.verses.every((v) => v.text.length > 10), id);
    assert.equal(c.translation, '개역한글판');
  }
  assert.equal(dw.nativityCard('nope'), null);
  assert.match(dw.nativityCard('birth').verses[0].text, /구유/);
  assert.equal(dw.nativityCard('epiphany').verses[0].ref, '마태복음 2:11');
});

test('plan slots: in story order, week 4 aligned to Dec 24, every window date has an entry', () => {
  assert.deepEqual(nativityPlanSlot('2026-11-29'), { segment: 'week1', index: 0 });
  assert.deepEqual(nativityPlanSlot('2026-12-24'), { segment: 'week4', index: 6 });
  assert.deepEqual(nativityPlanSlot('2026-12-20'), { segment: 'week4', index: 2 });
  assert.deepEqual(nativityPlanSlot('2023-12-24'), { segment: 'week4', index: 6 }, 'Dec 24 on a Sunday: week 4 is one day');
  assert.deepEqual(nativityPlanSlot('2023-12-23'), { segment: 'week3', index: 6 });
  assert.deepEqual(nativityPlanSlot('2026-12-25'), { segment: 'christmas', index: 0 });
  assert.deepEqual(nativityPlanSlot('2026-12-26'), { segment: 'afterglow', index: 0 });
  assert.deepEqual(nativityPlanSlot('2027-01-05'), { segment: 'afterglow', index: 10 });
  assert.deepEqual(nativityPlanSlot('2027-01-06'), { segment: 'epiphany', index: 0 });
  assert.equal(nativityPlanSlot('2026-11-28'), null);
  assert.equal(nativityPlanSlot('2027-01-07'), null);
  for (let y = 2023; y <= 2030; y++) {
    const first = adventStartDay(y);
    const last = Math.floor(Date.UTC(y + 1, 0, 6) / DAY);
    for (let d = first; d <= last; d++) {
      const date = dateOf(d);
      const slot = nativityPlanSlot(date);
      assert.ok(slot && slot.index >= 0 && slot.index < NATIVITY_PLAN_LENGTHS[slot.segment], `${date}`);
      const ref = dw.nativityRefFor(date);
      assert.ok(ref, `${date} has a plan entry`);
      assert.equal(dw.forDate(date).ref, ref);
    }
  }
});

test('daily word: the plan inside the window, the curated pool outside', () => {
  assert.equal(dw.forDate('2026-11-29').ref, '이사야 7:14');
  assert.equal(dw.forDate('2026-12-24').ref, '누가복음 2:6-7');
  assert.equal(dw.forDate('2026-12-25').ref, '누가복음 2:10-11');
  assert.equal(dw.forDate('2027-01-01').ref, '누가복음 2:21', 'the 8th day: named Jesus');
  assert.equal(dw.forDate('2027-01-06').ref, '마태복음 2:11');
  const w = dw.forDate('2026-12-24');
  assert.equal(w.lines.length, 2);
  assert.equal(w.translation, '개역한글판');
  // Same verse for everyone (a fresh instance agrees), and outside the window the pool resumes.
  assert.equal(new DailyWord().forDate('2026-12-10').ref, dw.forDate('2026-12-10').ref);
  for (const date of ['2026-11-28', '2027-01-07', '2026-07-01']) {
    assert.equal(dw.forDate(date).ref, pool.forDate(date).ref, date);
    assert.equal(dw.nativityRefFor(date), null);
  }
});

test('a bad plan file is reported, and its days fall back to the curated pool', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nat-'));
  const file = join(dir, 'plan.json');
  writeFileSync(
    file,
    JSON.stringify({
      segments: {
        week1: ['이사야 7:14', '없는책 1:1', '이사야 9:6-9', '이사야 999:1', '미가 5:2', '누가복음 1:26-28'],
        week2: [],
        extra: [],
      },
    }),
  );
  const bad = new DailyWord(undefined, undefined, file);
  const errors = bad.nativityErrors.join('\n');
  assert.match(errors, /week1: 6 entries, expected 7/);
  assert.match(errors, /bad reference/);
  assert.match(errors, /bad range \(max 3 verses\)/);
  assert.match(errors, /no such verse/);
  assert.match(errors, /week2: 0 entries/);
  assert.match(errors, /week3: missing/);
  assert.match(errors, /unknown segment: extra/);
  assert.equal(bad.forDate('2026-11-29').ref, '이사야 7:14');
  assert.equal(bad.forDate('2026-11-30').ref, pool.forDate('2026-11-30').ref, 'invalid entry → curated');
  assert.equal(bad.forDate('2026-12-24').ref, pool.forDate('2026-12-24').ref, 'missing segment → curated');
  const broken = join(dir, 'broken.json');
  writeFileSync(broken, '{');
  assert.match(new DailyWord(undefined, undefined, broken).nativityErrors[0], /cannot read/);
});

// ---------------------------------------------------------------- notices

const keys = webpush.generateVAPIDKeys();
const ecdh = createECDH('prime256v1');
ecdh.generateKeys();
const p256dh = ecdh.getPublicKey().toString('base64url');
const auth = Buffer.alloc(16, 3).toString('base64url');

function setup(db = openDb(':memory:')) {
  const make = () => {
    const push = new PushService(db, null, { publicKey: keys.publicKey, privateKey: keys.privateKey, subject: 'mailto:test@example.test', mock: true, testMode: true });
    push.presence = (id) => s.presence.get(id) ?? { online: false, visible: false };
    push.inAppAll = (scene, text) => s.broadcasts.push({ scene, text });
    return push;
  };
  const s = {
    db,
    presence: new Map(),
    broadcasts: [],
    make,
    user: (name) => db.prepare('INSERT INTO users (google_sub, nickname, created_at) VALUES (?, ?, ?)').run(`sub-${name}`, name, Date.now()).lastInsertRowid,
  };
  s.push = make();
  s.subscribe = (id) => s.push.subscribe(id, { endpoint: `https://push.test/${id}-${Math.random()}`, keys: { p256dh, auth } }, 'test');
  return s;
}

const nativitySent = (push) => push.deliveries.filter((d) => d.payload.kind === 'nativity');

test('notice windows: 08:00 KST on a scene\'s first day, the birth at 19:00 on Dec 24, until the evening', () => {
  assert.equal(nativityNoticeDue(kst('2026-11-29T07:59:00')), null);
  assert.deepEqual(nativityNoticeDue(kst('2026-11-29T08:00:00')), { scene: 'annunciation', key: '2026-annunciation' });
  assert.equal(nativityNoticeDue(kst('2026-11-29T22:00:00')), null);
  assert.equal(nativityNoticeDue(kst('2026-11-30T08:00:00')), null, 'only on the first day');
  assert.equal(nativityNoticeDue(kst('2026-12-06T09:00:00'))?.scene, 'visitation');
  assert.equal(nativityNoticeDue(kst('2026-12-13T09:00:00'))?.scene, 'journey');
  assert.equal(nativityNoticeDue(kst('2026-12-20T09:00:00'))?.scene, 'noroom');
  assert.equal(nativityNoticeDue(kst('2026-12-24T18:30:00')), null, 'the birth notice waits for 19:00');
  assert.equal(nativityNoticeDue(kst('2026-12-24T19:00:00'))?.scene, 'birth');
  assert.equal(nativityNoticeDue(kst('2026-12-24T22:59:00'))?.scene, 'birth');
  assert.equal(nativityNoticeDue(kst('2026-12-24T23:00:00')), null);
  assert.equal(nativityNoticeDue(kst('2026-12-25T08:00:00'))?.scene, 'shepherds');
  assert.equal(nativityNoticeDue(kst('2026-12-26T08:00:00'))?.scene, 'magi');
  assert.equal(nativityNoticeDue(kst('2026-12-27T08:00:00')), null);
  assert.deepEqual(nativityNoticeDue(kst('2027-01-06T08:00:00')), { scene: 'epiphany', key: '2026-epiphany' });
  // 2023: Dec 24 is the week-4 Sunday: the morning notice and the evening birth share the day.
  assert.equal(nativityNoticeDue(kst('2023-12-24T08:00:00'))?.scene, 'noroom');
  assert.equal(nativityNoticeDue(kst('2023-12-24T19:00:00'))?.scene, 'birth');
});

test('scene push: once per scene per account across ticks and restarts; pref off → none; visible → toast only', async () => {
  const s = setup();
  const a = s.user('a');
  const b = s.user('b');
  const c = s.user('c');
  const g = s.user('g'); // no device
  for (const id of [a, b, c]) s.subscribe(id);
  s.push.setPrefs(b, { nativity: false });
  s.presence.set(c, { online: true, visible: true });
  assert.equal(s.push.prefs(a).nativity, true, 'default on');
  assert.equal(s.push.prefs(g).nativity, true);
  assert.equal(s.push.prefs(b).nativity, false);

  // Before 08:00: nothing.
  let r = await s.push.tick(kst('2026-11-29T07:59:00'));
  assert.equal(r.nativity, 0);
  assert.equal(s.broadcasts.length, 0);

  r = await s.push.tick(kst('2026-11-29T08:00:00'));
  assert.equal(r.nativity, 1);
  let sent = nativitySent(s.push);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].userId, a);
  assert.deepEqual(sent[0].payload, { kind: 'nativity', title: NATIVITY_NOTICES.annunciation.title, body: NATIVITY_NOTICES.annunciation.body, url: '/', tag: 'nativity' });
  assert.deepEqual(s.broadcasts, [{ scene: 'annunciation', text: NATIVITY_NOTICES.annunciation.title }]);

  // Later ticks, and a "restarted" service on the same DB: nothing more.
  await s.push.tick(kst('2026-11-29T08:01:00'));
  await s.push.tick(kst('2026-11-29T15:00:00'));
  const again = s.make();
  r = await again.tick(kst('2026-11-29T16:00:00'));
  assert.equal(r.nativity, 0);
  assert.equal(nativitySent(again).length, 0);
  assert.equal(nativitySent(s.push).length, 1);
  assert.equal(s.broadcasts.length, 1, 'one broadcast per scene');
  // c (visible) was claimed without a push; switching visibility off later doesn't resend.
  s.presence.delete(c);
  await s.push.tick(kst('2026-11-29T17:00:00'));
  assert.equal(nativitySent(s.push).length, 1);

  // Each new scene once, at its hour.
  await s.push.tick(kst('2026-12-24T18:59:00'));
  assert.deepEqual(nativitySent(s.push).map((d) => d.payload.title).slice(1), [], 'the week-4 notice belongs to Dec 20 (missed), not before 19:00');
  await s.push.tick(kst('2026-12-24T19:00:00'));
  await s.push.tick(kst('2026-12-24T19:30:00'));
  sent = nativitySent(s.push);
  assert.deepEqual(sent.slice(1).map((d) => [d.userId, d.payload.title]).sort(), [[a, NATIVITY_NOTICES.birth.title], [c, NATIVITY_NOTICES.birth.title]].sort());
  assert.equal(s.broadcasts.at(-1).scene, 'birth');
  // After the window: nothing (Dec 25 22:00+).
  await s.push.tick(kst('2026-12-25T22:30:00'));
  assert.equal(nativitySent(s.push).length, 3);
  assert.equal(s.broadcasts.length, 2);
  // Account deletion removes its claims (cascade).
  s.db.prepare('DELETE FROM users WHERE id = ?').run(a);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM nativity_push WHERE user_id = ?').get(a).n, 0);
});

test('the toast broadcast works without Web Push configured', async () => {
  const db = openDb(':memory:');
  const push = new PushService(db, null, {});
  const toasts = [];
  push.inAppAll = (scene, text) => toasts.push(scene);
  assert.equal(push.enabled, false);
  await push.tick(kst('2026-12-26T08:00:00'));
  await push.tick(kst('2026-12-26T09:00:00'));
  assert.deepEqual(toasts, ['magi']);
});
