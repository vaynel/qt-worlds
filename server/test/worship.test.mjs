import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TERMS_VERSION, worshipVideoId } from '../dist/shared/protocol.js';
import { openDb } from '../dist/server/src/db.js';
import { WorshipService } from '../dist/server/src/worship.js';

function setup(t, title = async () => '공동 상영') {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const user = db.prepare('INSERT INTO users(id,google_sub,nickname,created_at,terms_agreed_at,terms_version) VALUES (?,?,?,?,?,?)');
  for (let id = 1; id <= 4; id++) user.run(id, 'user' + id, '성도' + id, 0, 0, TERMS_VERSION);
  const clock = { now: 345_678 };
  const service = () => new WorshipService(db, title, () => clock.now);
  return { db, clock, service, worship: service() };
}

const body = (id, durationSec = 60) => ({ url: 'https://youtu.be/' + id, durationSec, requestId: 'request-' + id });
const first = body('aaaaaaaaaaa');
const second = body('bbbbbbbbbbb');
const endsAt = track => track.startedAt + track.durationSec * 1000;
const defaults = ['zNfnWXIK-AE', 'RORNdYLe7LI', '2hpCeV0_tO4'];

test('the three default songs loop in order for all listeners across restarts and idle periods', t => {
  const { worship, service, clock } = setup(t);
  const durations = [370, 285, 531];
  for (let i = 0; i < defaults.length; i++) {
    const current = worship.state(null).current;
    assert.equal(current.id, 0);
    assert.equal(current.videoId, defaults[i]);
    assert.equal(current.durationSec, durations[i]);
    assert.equal(current.startedAt, clock.now);
    clock.now = endsAt(current) - 1;
    assert.deepEqual(service().state(2).current, current);
    clock.now++;
  }
  clock.now += 97 * 1_186_000 + 1234;
  assert.equal(service().state(null).current.videoId, defaults[0]);
  assert.equal(worship.state(null).current.startedAt, clock.now - 1234);
});

test('screening only accepts canonical YouTube IDs from known video URLs', () => {
  for (const url of ['aaaaaaaaaaa', first.url, 'https://www.youtube.com/watch?v=aaaaaaaaaaa&t=90', 'https://m.youtube.com/shorts/aaaaaaaaaaa'])
    assert.equal(worshipVideoId(url), 'aaaaaaaaaaa');
  for (const url of ['https://other.example/watch?v=aaaaaaaaaaa', 'https://youtube.com.other.example/watch?v=aaaaaaaaaaa', 'https://youtu.be@other.example/aaaaaaaaaaa', 'https://youtube.com/playlist?list=aaaaaaaaaaa', 'javascript:aaaaaaaaaaa', 'https://youtu.be/aaaaaaaaaaa/more', {}, ''])
    assert.equal(worshipVideoId(url), null);
});

test('requested tracks share a server timeline, persist on restart, then return to the default', async t => {
  const { worship, service, clock } = setup(t);
  const initial = worship.state(null);
  assert.equal(initial.current.id, 0);
  assert.equal(initial.current.videoId, defaults[0]);
  assert.ok(initial.current.startedAt <= clock.now);
  const a = await worship.add(1, first);
  assert.deepEqual(a.current, initial.current);
  assert.equal(a.queue[0].mine, true);
  clock.now += 5000;
  const b = await worship.add(2, second);
  assert.deepEqual(b.current, initial.current);
  assert.equal(b.queue[1].mine, true);
  assert.equal(await worship.add(2, second).then(s => s.queue.length), 2);
  assert.deepEqual(Object.keys(service().state(null).queue[0]).sort(), ['id', 'videoId', 'title', 'durationSec'].sort());
  clock.now = endsAt(initial.current) - 1;
  const waiting = service().state(null);
  assert.deepEqual(waiting.current, initial.current);
  assert.deepEqual(waiting.queue.map(t => t.id), b.queue.map(t => t.id));
  clock.now++;
  const playing = service().state(1);
  assert.equal(playing.current.id, a.queue[0].id);
  assert.equal(playing.current.startedAt, clock.now);
  assert.equal(playing.current.mine, true);
  assert.equal(playing.queue.length, 1);
  clock.now += 70_000;
  assert.equal(service().state(null).current.startedAt, endsAt(playing.current));
  assert.equal(worship.state(null).current.id, b.queue[1].id);
  clock.now += 90_000;
  const resumed = service().state(null).current;
  assert.equal(resumed.videoId, defaults[1]);
  assert.equal(resumed.startedAt, endsAt(initial.current) + 120_000);
  assert.equal((await worship.add(1, first)).current.id, 0); // a retry after completion
});

test('a long request pauses the default order and downtime after it counts toward the resumed music', async t => {
  const { worship, service, clock } = setup(t);
  const origin = clock.now;
  worship.state(null);
  clock.now += 380_000;
  const { current } = await worship.add(1, body('ccccccccccc', 900));
  assert.equal(current.videoId, defaults[1]);
  const resumeAt = endsAt(current) + 900_000;
  clock.now = resumeAt + 530_900;
  const resumed = service().state(null).current;
  assert.equal(resumed.videoId, defaults[2]);
  assert.equal(resumed.startedAt, resumeAt);
  clock.now += 100;
  assert.equal(service().state(null).current.videoId, defaults[0]);
  assert.equal(worship.state(1).current.startedAt, origin + 2_086_000);
});

test('a request scheduled before the playlist upgrade keeps its deadline, followed by the new first song', t => {
  const { db, clock, service } = setup(t);
  const switchAt = clock.now + 100_000;
  db.prepare('INSERT INTO worship_queue_start VALUES (1, ?)').run(switchAt);
  db.prepare('INSERT INTO worship_requests(user_id, request_id, video_id, title, duration_sec, created_at) VALUES (1, ?, ?, ?, 60, ?)').run('pre-upgrade', 'aaaaaaaaaaa', '기존 신청', clock.now);
  const waiting = service().state(null);
  assert.equal(waiting.current.videoId, 'FKl_HuAfr7I');
  assert.equal(endsAt(waiting.current), switchAt);
  clock.now = switchAt;
  assert.equal(service().state(null).current.title, '기존 신청');
  clock.now += 60_000;
  const current = service().state(null).current;
  assert.equal(current.videoId, defaults[0]);
  assert.equal(current.startedAt, clock.now);
});

test('queue ownership, stale skips and bounds', async t => {
  const { worship, clock } = setup(t);
  const initial = await worship.add(1, first);
  clock.now = endsAt(initial.current);
  const { current } = worship.state(1);
  await assert.rejects(worship.add(2, first), { code: 'duplicate_video' });
  const b = await worship.add(2, second);
  await assert.rejects(worship.add(2, body('ccccccccccc')), { code: 'already_waiting' });
  await assert.rejects(worship.add(3, body('ccccccccccc', 901)), { code: 'invalid_duration' });
  assert.equal(worship.cancel(3, b.queue[0].id).queue.length, 1);
  assert.equal(worship.cancel(2, b.queue[0].id).queue.length, 0);
  assert.equal(worship.cancel(2, b.queue[0].id).queue.length, 0);
  await worship.add(2, body('ccccccccccc'));
  assert.equal(worship.skip(1, current).current.videoId, 'ccccccccccc');
  assert.equal(worship.skip(1, current).current.videoId, 'ccccccccccc');
  assert.throws(() => worship.cancel(2, worship.state(2).current.id), { code: 'already_playing' });
  clock.now += 5000;
  const lastRequest = worship.state(1).current;
  const resumed = worship.skip(1, lastRequest).current;
  assert.equal(resumed.videoId, defaults[1]);
  assert.equal(resumed.startedAt, clock.now);
  assert.deepEqual(worship.skip(1, lastRequest).current, resumed);
});

test('canceling the first waiting request preserves the current default and the next request starts at its end', async t => {
  const { worship, clock, service } = setup(t);
  const { current, queue } = await worship.add(1, first);
  await worship.add(2, second);
  const after = worship.cancel(1, queue[0].id);
  assert.deepEqual(after.current, current);
  assert.deepEqual(after.queue.map(t => t.videoId), ['bbbbbbbbbbb']);
  clock.now = endsAt(current) + 2000;
  const next = service().state(2).current;
  assert.equal(next.videoId, 'bbbbbbbbbbb');
  assert.equal(next.startedAt, endsAt(current));
});

test('in-flight retries share one lookup; two simultaneous requests cannot enqueue the same song', async t => {
  let resolve;
  let calls = 0;
  const metadata = new Promise(r => { resolve = r; });
  const { worship } = setup(t, async () => { calls++; return metadata; });
  const initial = worship.add(1, first);
  const repeated = worship.add(1, first);
  const other = worship.add(2, first);
  assert.equal(calls, 2);
  resolve('동시 신청');
  assert.deepEqual(await initial, await repeated);
  await assert.rejects(other, { code: 'duplicate_video' });
  assert.deepEqual(worship.state(1).queue.map(t => t.videoId), ['aaaaaaaaaaa']);
});

test('withdrawal removes requests and purging erases retained rows', async t => {
  const { db, clock, worship } = setup(t);
  const initial = await worship.add(1, first);
  clock.now = endsAt(initial.current);
  assert.equal(worship.state(1).current.id, initial.queue[0].id);
  await worship.add(2, second);
  db.prepare('DELETE FROM users WHERE id = 1').run();
  assert.equal(worship.state(2).current.videoId, 'bbbbbbbbbbb');
  clock.now += 86_400_000 + 65_000;
  worship.sweep();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM worship_requests').get().n, 0);
});

test('limits the whole queue and never commits a lookup after its session is revoked', async t => {
  let resolve;
  const pending = new Promise(r => { resolve = r; });
  const { db, worship } = setup(t, async id => id === 'zzzzzzzzzzz' ? pending : id);
  let authorized = true;
  const attempt = worship.add(1, body('zzzzzzzzzzz'), () => {
    if (!authorized) throw new Error('session revoked');
  });
  authorized = false;
  resolve('로그아웃 뒤 응답');
  await assert.rejects(attempt, /session revoked/);
  assert.equal(worship.state(null).current.id, 0);
  for (let id = 1; id <= 13; id++) {
    if (id > 4) db.prepare('INSERT INTO users(id,google_sub,nickname,created_at,terms_agreed_at,terms_version) VALUES (?,?,?,?,?,?)')
      .run(id, 'user' + id, '성도' + id, 0, 0, TERMS_VERSION);
    if (id <= 12) await worship.add(id, body(String(id).padStart(11, '0')));
  }
  assert.equal(worship.state(null).queue.length, 12);
  await assert.rejects(worship.add(13, body('ccccccccccc')), { code: 'queue_full' });
  assert.throws(() => worship.skip(1, {}), { code: 'invalid_track' });
});
